"""Private n8n gateway for the Fossibot's Termux SMS sender."""

import argparse
from datetime import datetime
from hmac import compare_digest
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import threading
from zoneinfo import ZoneInfo


def main():
    options = argparse.ArgumentParser()
    options.add_argument('--bind', required=True)
    options.add_argument('--port', type=int, default=15680)
    options.add_argument('--send', action='store_true')
    args = options.parse_args()
    state = Path.home() / '.config/lvtp-notifications'
    numbers = list(json.loads((state / 'sms-recipients.json').read_text()).values())
    if len(set(numbers)) != 4 or any(not re.fullmatch(r'\+[1-9]\d{7,14}', n) for n in numbers):
        raise ValueError('Four distinct international phone numbers are required')
    token = (state / 'sms-gateway.token').read_text().strip()
    if not re.fullmatch(r'[a-f0-9]{64}', token):
        raise ValueError('Invalid gateway token')
    database = state / ('sms.sqlite3' if args.send else 'sms-dry-run.sqlite3')
    with sqlite3.connect(database) as db:
        db.execute('CREATE TABLE IF NOT EXISTS alerts (reference TEXT, pickup TEXT, status TEXT, PRIMARY KEY (reference, pickup))')

    phone_ssh = [
        'ssh', '-p', '18023', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
        '-o', 'HostKeyAlias=[100.96.209.5]:8022', '-o', 'StrictHostKeyChecking=yes',
        '-o', 'ConnectTimeout=4', '-i', str(Path.home() / '.ssh/moni_fossibot_termux'),
        'u0_a254@127.0.0.1',
    ]

    def phone_ready():
        try:
            result = subprocess.run(
                [*phone_ssh, 'command', '-v', 'termux-sms-send'],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=6,
            )
            return result.returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            return False

    def submit(reference, pickup):
        local = datetime.fromisoformat(pickup.replace('Z', '+00:00')).astimezone(ZoneInfo('Europe/Brussels'))
        message = f'LVTransport: nueva solicitud {reference}. Recogida {local:%d/%m/%Y %H:%M} (Belgica).'
        status = 'unconfirmed'
        try:
            if args.send:
                result = subprocess.run(
                    [*phone_ssh, 'termux-sms-send', '-n', ','.join(numbers)],
                    input=message, text=True, capture_output=True, timeout=25,
                )
                if result.returncode == 0 and not result.stderr.strip():
                    status = 'submitted_to_phone'
            else:
                status = 'dry_run'
        except (OSError, subprocess.TimeoutExpired):
            pass
        finally:
            with sqlite3.connect(database) as db:
                db.execute('UPDATE alerts SET status=? WHERE reference=? AND pickup=?', (status, reference, pickup))

    wake_worker = threading.Event()
    stop_worker = threading.Event()

    def drain():
        while not stop_worker.is_set():
            wake_worker.clear()
            if args.send:
                with sqlite3.connect(database) as db:
                    pending = db.execute("SELECT 1 FROM alerts WHERE status='queued' LIMIT 1").fetchone()
                if not pending:
                    wake_worker.wait(1)
                    continue
                if not phone_ready():
                    stop_worker.wait(10)
                    continue
                if stop_worker.is_set():
                    return
            with sqlite3.connect(database) as db:
                # Claim before invoking Termux. A crash after claiming leaves
                # an ambiguous delivery for review, never an automatic resend.
                alert = db.execute("""
                    UPDATE alerts SET status='sending'
                    WHERE rowid = (SELECT rowid FROM alerts WHERE status='queued' ORDER BY rowid LIMIT 1)
                    RETURNING reference, pickup
                """).fetchone()
            if alert:
                submit(*alert)
            else:
                wake_worker.wait(1)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def authenticated(self):
            auth = self.headers.get('Authorization', '').encode('utf-8')
            return compare_digest(auth, ('Bearer ' + token).encode())

        def finish_with(self, code, data=None):
            self.send_response(code)
            if data is not None:
                payload = json.dumps(data).encode()
                self.send_header('Content-Type', 'application/json')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            if data is not None:
                self.wfile.write(payload)

        def do_GET(self):
            if self.path != '/health':
                return self.finish_with(404)
            health = {'mode': 'send' if args.send else 'dry-run', 'recipients': len(numbers)}
            if self.authenticated():
                try:
                    with sqlite3.connect(database, timeout=1) as db:
                        totals = dict(db.execute('SELECT status, COUNT(*) FROM alerts GROUP BY status'))
                except sqlite3.Error:
                    return self.finish_with(503, {**health, 'queue': 'unavailable'})
                health['alerts'] = {
                    status: totals.get(status, 0)
                    for status in ('queued', 'sending', 'unconfirmed', 'accepted', 'submitted_to_phone', 'dry_run')
                }
            self.finish_with(200, health)

        def do_POST(self):
            if self.path != '/booking-alert':
                return self.finish_with(404)
            if not self.authenticated():
                return self.finish_with(401)
            try:
                size = int(self.headers.get('Content-Length', '0'))
                if not 0 < size <= 1024:
                    raise ValueError
                self.connection.settimeout(3)
                data = json.loads(self.rfile.read(size))
                reference, pickup = data['referenceCode'], data['scheduleAt']
                if not re.fullmatch(r'[0-9]{5}', reference) or not re.fullmatch(
                    r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z', pickup
                ):
                    raise ValueError
                datetime.fromisoformat(pickup.replace('Z', '+00:00'))
            except (ValueError, TypeError, KeyError, OSError):
                return self.finish_with(400)
            with sqlite3.connect(database) as db:
                db.execute('INSERT OR IGNORE INTO alerts VALUES (?, ?, ?)', (reference, pickup, 'queued'))
            wake_worker.set()
            self.finish_with(202)

    with HTTPServer((args.bind, args.port), Handler) as server:
        worker = threading.Thread(target=drain, daemon=True)
        worker.start()
        try:
            server.serve_forever()
        finally:
            stop_worker.set()
            wake_worker.set()
            worker.join()


if __name__ == '__main__':
    main()
