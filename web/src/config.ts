export const config = {
  appName: 'Decoy',
  appDescription:
    'On Stellar, the hack is the off switch. One exploit on a funded decoy pays the hunter and freezes the whole pool fleet in the same transaction.',
  // TBD: set when the repository is public. Empty hides the GitHub button.
  repoUrl: '' as string,
  explorer: 'https://stellar.expert/explorer/testnet',
  horizon: 'https://horizon-testnet.stellar.org',
  nav: [
    { to: '/fleet', label: 'Fleet' },
    { to: '/hunt', label: 'Hunt' },
    { to: '/timeline', label: 'Timeline' },
    { to: '/lp', label: 'LPs' },
    { to: '/proofs', label: 'Proofs' },
    { to: '/zk', label: 'ZK' },
  ],
} as const
