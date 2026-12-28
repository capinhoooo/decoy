export const routes = [
  { path: '/', label: 'Home', title: 'Decoy: the hack is the off switch' },
  { path: '/fleet', label: 'Fleet', title: 'Fleet | Decoy' },
  { path: '/hunt', label: 'Hunt', title: 'Hunt | Decoy' },
  { path: '/timeline', label: 'Timeline', title: 'Timeline | Decoy' },
  { path: '/lp', label: 'LPs', title: 'LPs | Decoy' },
  { path: '/proofs', label: 'Proofs', title: 'Proofs | Decoy' },
  { path: '/zk', label: 'ZK', title: 'Anonymous claims | Decoy' },
] as const

/** Header links, in order. */
export const navItems = routes.filter((r) => r.path !== '/')
