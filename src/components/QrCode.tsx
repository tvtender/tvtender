import { encode } from "uqr";

/** A QR code as one SVG path, dark on white whatever the page looks like: cameras need the contrast and the border. */
export function QrCode({ value, label, size = 150 }: { value: string; label: string; size?: number }) {
  const { data, size: n } = encode(value, { ecc: "M", border: 2 });
  let d = "";
  data.forEach((row, y) => row.forEach((dark, x) => (d += dark ? `M${x} ${y}h1v1h-1z` : "")));
  return (
    <svg className="qr" width={size} height={size} viewBox={`0 0 ${n} ${n}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#111" />
    </svg>
  );
}
