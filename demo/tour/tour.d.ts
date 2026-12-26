declare module "tour:channels" {
  const saved: { channels: { name: string; category: string; logo: string | null }[]; mom: string[] };
  export default saved;
}
