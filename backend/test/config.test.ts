import { describe, expect, test } from 'bun:test';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { ConfigError, loadConfig } from '../src/config.ts';
import { censor } from '../src/lib/logger.ts';
import { TRIPWIRE, contractId } from './helpers.ts';

const base = { DATABASE_URL: 'postgresql://decoy:decoy@localhost:5433/decoy' };

const issues = (env: Record<string, string | undefined>) => {
  try {
    loadConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) return err.issues.join('\n');
    throw err;
  }
  return '';
};

describe('loadConfig', () => {
  test('defaults: API 3700, testnet, CORS for the web app, keeper on', () => {
    const c = loadConfig(base);
    expect(c.port).toBe(3700);
    expect(c.corsOrigins).toEqual(['http://localhost:3200']);
    expect(c.networkPassphrase).toBe(Networks.TESTNET);
    expect(c.isTestnet).toBe(true);
    expect(c.rpcUrl).toBe('https://soroban-testnet.stellar.org');
    expect(c.keeperEnabled).toBe(true);
    expect(c.keeperSecret).toBeUndefined();
    expect(c.tripwireId).toBeUndefined();
    expect(c.pokeIntervalSec).toBe(300);
    expect(c.eventsIntervalSec).toBe(10);
    expect(c.keepaliveIntervalSec).toBe(21_600);
  });

  test('empty strings from compose count as unset', () => {
    const c = loadConfig({ ...base, TRIPWIRE_ID: '', KEEPER_SECRET: ' ', APP_PORT: '' });
    expect(c.tripwireId).toBeUndefined();
    expect(c.keeperSecret).toBeUndefined();
    expect(c.port).toBe(3700);
  });

  test('requires DATABASE_URL and never asks for JWT_SECRET', () => {
    const msg = issues({});
    expect(msg).toContain('DATABASE_URL');
    expect(msg).not.toContain('JWT');
  });

  test('reports every problem at once', () => {
    const msg = issues({
      DATABASE_URL: 'mysql://x',
      TRIPWIRE_ID: 'GABC',
      KEEPER_SECRET: 'not-a-seed',
      POKE_INTERVAL_SEC: '1',
    });
    for (const key of ['DATABASE_URL', 'TRIPWIRE_ID', 'KEEPER_SECRET', 'POKE_INTERVAL_SEC']) {
      expect(msg).toContain(key);
    }
  });

  test('accepts a valid tripwire id and keeper seed', () => {
    const seed = Keypair.random().secret();
    const c = loadConfig({ ...base, TRIPWIRE_ID: TRIPWIRE, KEEPER_SECRET: seed });
    expect(c.tripwireId).toBe(TRIPWIRE);
    expect(c.keeperSecret).toBe(seed);
  });

  test('rejects wildcard and path-carrying CORS origins', () => {
    expect(issues({ ...base, CORS_ORIGINS: '*' })).toContain('invalid origin');
    expect(issues({ ...base, CORS_ORIGINS: 'https://a.example/path' })).toContain('invalid origin');
    expect(loadConfig({ ...base, CORS_ORIGINS: 'https://a.example, http://localhost:3200' }).corsOrigins)
      .toEqual(['https://a.example', 'http://localhost:3200']);
  });

  test('plain http RPC is only allowed on localhost', () => {
    expect(issues({ ...base, RPC_URL: 'http://rpc.example.com' })).toContain('https');
    const c = loadConfig({ ...base, RPC_URL: 'http://localhost:8000/rpc' });
    expect(c.rpcAllowHttp).toBe(true);
  });

  test('boolean flags', () => {
    expect(loadConfig({ ...base, KEEPER_ENABLED: 'false' }).keeperEnabled).toBe(false);
    expect(loadConfig({ ...base, KEEPER_ENABLED: '0' }).keeperEnabled).toBe(false);
    expect(issues({ ...base, KEEPER_ENABLED: 'yes' })).toContain('KEEPER_ENABLED');
  });

  test('a non-testnet passphrase is flagged so friendbot is never used', () => {
    expect(loadConfig({ ...base, NETWORK_PASSPHRASE: Networks.PUBLIC }).isTestnet).toBe(false);
  });
});

describe('ZK relayer keys', () => {
  const zk = { ...base, ZK_CLAIMER_ID: contractId(20), ZK_TRIPWIRE_ID: contractId(21) };
  const relayer = Keypair.random().secret();
  const faucet = Keypair.random().secret();

  test('off by default; on with a relayer seed, the faucet optional', () => {
    expect(loadConfig(zk).zk?.relay).toBeNull();
    const c = loadConfig({ ...zk, ZK_RELAYER_SECRET: relayer });
    expect(c.zk?.relay).toEqual({ relayerSecret: relayer, faucetSecret: null, dailyCap: 50, maxFeeStroops: 1_000_000_000n });
    const f = loadConfig({ ...zk, ZK_RELAYER_SECRET: relayer, ZK_FAUCET_SECRET: faucet, ZK_RELAY_DAILY_CAP: '5' });
    expect([f.zk?.relay?.faucetSecret, f.zk?.relay?.dailyCap]).toEqual([faucet, 5]);
  });

  test('refused: bad seeds, no claimer, faucet without relayer, shared keys, mainnet', () => {
    expect(issues({ ...zk, ZK_RELAYER_SECRET: 'SNOTASEED' })).toContain('ZK_RELAYER_SECRET must be an S... seed');
    expect(issues({ ...base, ZK_RELAYER_SECRET: relayer })).toContain('ZK_RELAYER_SECRET: set without ZK_CLAIMER_ID');
    expect(issues({ ...zk, ZK_FAUCET_SECRET: faucet })).toContain('ZK_FAUCET_SECRET: set without ZK_RELAYER_SECRET');
    expect(issues({ ...zk, ZK_RELAYER_SECRET: relayer, ZK_FAUCET_SECRET: relayer })).toContain('must differ from ZK_FAUCET_SECRET');
    expect(issues({ ...zk, ZK_RELAYER_SECRET: relayer, KEEPER_SECRET: relayer })).toContain('must differ from KEEPER_SECRET');
    expect(issues({ ...zk, ZK_RELAYER_SECRET: relayer, NETWORK_PASSPHRASE: Networks.PUBLIC })).toContain('testnet only');
    expect(issues({ ...zk, ZK_RELAYER_SECRET: relayer, ZK_RELAY_DAILY_CAP: '0' })).toContain('ZK_RELAY_DAILY_CAP');
  });

  test('the seeds are redacted by the Workers logger', () => {
    const out = censor({ zk: { relay: { relayerSecret: relayer, faucetSecret: faucet } }, ZK_RELAYER_SECRET: relayer }) as Record<string, unknown>;
    const dump = JSON.stringify(out);
    expect(dump).not.toContain(relayer);
    expect(dump).not.toContain(faucet);
  });
});
