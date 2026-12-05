export function RideSupport({ referenceCode }: { referenceCode?: string }) {
  const subject = referenceCode ? `Vraag over mijn rit ${referenceCode}` : 'Vraag over mijn rit';

  return <div className="space-y-2 text-sm text-lv-mist">
    <p>{referenceCode ? `Hulp nodig? Vermeld ritcode ${referenceCode}.` : 'Hulp nodig bij uw rit?'}</p>
    <div className="flex flex-wrap gap-x-5 gap-y-2">
      <a className="text-lv-champagne underline underline-offset-4" href="tel:+32466487936">
        Bel LVTransport
      </a>
      <a className="text-lv-champagne underline underline-offset-4"
        href={`mailto:info@lvtransport.be?subject=${encodeURIComponent(subject)}`}
        aria-label={referenceCode ? `E-mail LVTransport over rit ${referenceCode}` : 'E-mail LVTransport'}>
        E-mail LVTransport
      </a>
    </div>
  </div>;
}
