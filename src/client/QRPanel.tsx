import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

export function QRPanel({ url }: { url: string }) {
  const [dataUrl, setDataUrl] = useState<string>('');
  useEffect(() => {
    let valid = true;
    QRCode.toDataURL(url, { margin: 1, width: 236, color: { dark: '#071013', light: '#f3f6ec' } })
      .then((next) => {
        if (valid) setDataUrl(next);
      })
      .catch(() => {
        if (valid) setDataUrl('');
      });
    return () => {
      valid = false;
    };
  }, [url]);
  return (
    <div className="qr-panel">
      {dataUrl ? (
        <img alt="QR code for this mosaic" src={dataUrl} />
      ) : (
        <div className="qr-loading">Preparing code…</div>
      )}
      <div>
        <span className="eyebrow">Invite nearby screens</span>
        <p>Scan this code, then place the new screen in the layout.</p>
      </div>
    </div>
  );
}
