"use client";

import { useState } from "react";

/** A channel's logo in a list row, loaded by the browser straight from where it lives. Blank when there's none or it doesn't load. */
export function ChannelLogo({ src }: { src: string | null }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="cl-logo" aria-hidden="true">
      {src && !broken && (
        // eslint-disable-next-line @next/next/no-img-element -- hotlinked logo, by design
        <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      )}
    </span>
  );
}
