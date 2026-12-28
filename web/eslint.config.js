//  @ts-check

import { tanstackConfig } from '@tanstack/eslint-config'

export default [
  {
    ignores: [
      'scripts/**',
      'eslint.config.js',
      'prettier.config.js',
      '.reanimate/**',
      '.shots/**',
      '.output/**',
      '.netlify/**',
      'dist/**',
      'e2e-report/**',
      'e2e-results/**',
    ],
  },
  ...tanstackConfig,
]
