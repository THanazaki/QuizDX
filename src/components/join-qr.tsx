"use client";

import QRCode from "qrcode";
import { useEffect, useState } from "react";

/** 解答者端末の参加URL。`NEXT_PUBLIC_APP_URL` がなければ、開いているページのホストを使う。 */
export function joinUrl(roomId: string, token: string) {
  const base = (process.env.NEXT_PUBLIC_APP_URL || window.location.origin).replace(/\/$/, "");
  return `${base}/rooms/${roomId}/play?token=${token}`;
}

/** 解答者端末（/play）専用のQR。司会者・公開端末のURLは渡さないこと。 */
export function JoinQr({ roomId, token, className = "" }: { roomId: string; token: string; className?: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void QRCode.toString(joinUrl(roomId, token), { type: "svg", margin: 2, errorCorrectionLevel: "M" }).then((s) => {
      if (active) setSvg(`data:image/svg+xml;utf8,${encodeURIComponent(s)}`);
    });
    return () => {
      active = false;
    };
  }, [roomId, token]);
  if (!svg) return <div className={`aspect-square bg-white ${className}`} />;
  // eslint-disable-next-line @next/next/no-img-element -- data URLなので最適化の対象外
  return <img src={svg} alt="参加用QRコード" className={`aspect-square bg-white ${className}`} />;
}
