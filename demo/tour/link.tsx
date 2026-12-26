// next/link for the tour. Only the country picker uses it: "fine-tune" shows that country's categories further down the page.
export default function Link({ href, ...rest }: { href: string } & React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  const group = new URLSearchParams(href.split("?")[1]).get("group") ?? "";
  // stopPropagation: it sits in the country's own label, which would tick it.
  return <a href="#categories" {...rest} onClick={(e) => { e.preventDefault(); e.stopPropagation(); document.dispatchEvent(new CustomEvent("tour:group", { detail: group })); }} />;
}
