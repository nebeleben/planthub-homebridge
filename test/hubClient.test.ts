import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { HubClient, HubError } from '../src/hubClient.js';

const STATUS = { hub_id: '7c4fadd1b69c', name: 'PlantHub-B69C', version: '1.1.0' };
const PLANT = {
  id: 1, name: 'Basil', temp: 6.4, moisture: 30, lux: 314, conductivity: 205, battery: null,
  last_seen_s: 12, stale: false, probe: null,
};

let server: Server | undefined;
afterEach(() => { server?.closeAllConnections(); server?.close(); server = undefined; });

async function hub(answer: RequestListener, timeoutMs = 1000): Promise<HubClient> {
  server = createServer(answer);
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
  return new HubClient('127.0.0.1', (server.address() as AddressInfo).port, timeoutMs);
}
const json = (status: unknown, plants: unknown): RequestListener => (req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.url === '/api/v1/status' ? status : plants));
};
async function failure(client: HubClient): Promise<HubError> {
  const e = await client.read().then(() => undefined, (err: unknown) => err);
  expect(e).toBeInstanceOf(HubError);
  return e as HubError;
}

describe('HubClient', () => {
  it('reads the hub and its plants', async () => {
    const client = await hub(json(STATUS, { plants: [PLANT] }));
    expect(await client.read()).toEqual({
      hubId: '7c4fadd1b69c', version: '1.1.0',
      plants: [{ id: 1, name: 'Basil', temp: 6.4, moisture: 30, lux: 314, battery: null, stale: false }],
    });
  });

  it('uses one connection at a time and lets the hub close it', async () => {
    let open = 0, most = 0; const connection: (string | undefined)[] = [];
    const client = await hub((req, res) => {
      connection.push(req.headers.connection); json(STATUS, { plants: [] })(req, res);
    });
    server!.on('connection', (s) => { most = Math.max(most, ++open); s.on('close', () => open--); });
    await client.read();
    expect(connection).toEqual(['close', 'close']);
    expect(most).toBe(1);
  });

  it('says when the firmware is too old', async () => {
    const { hub_id: _, ...old } = STATUS;
    expect((await failure(await hub(json(old, { plants: [PLANT] })))).kind).toBe('outdated');
    const { stale: __, ...oldPlant } = PLANT;
    expect((await failure(await hub(json(STATUS, { plants: [oldPlant] })))).kind).toBe('outdated');
  });

  it('is unreachable when nothing listens', async () => {
    const client = await hub(json(STATUS, { plants: [] }));
    await new Promise((done) => server!.close(done));
    expect((await failure(client)).kind).toBe('unreachable');
  });

  it('gives up on a hub that stops halfway through its answer', async () => {
    const client = await hub((_req, res) => { res.write('{"hub_id":'); }, 150);
    expect((await failure(client)).kind).toBe('unreachable');
  });

  it('gives up on a hub that keeps trickling', async () => {
    const client = await hub((_req, res) => {
      const t = setInterval(() => res.write(' '), 20); res.on('close', () => clearInterval(t));
    }, 150);
    expect((await failure(client)).kind).toBe('unreachable');
  });

  it('does not take another device for a hub', async () => {
    expect((await failure(await hub((_q, r) => r.end('<html>router</html>')))).kind).toBe('invalid');
    expect((await failure(await hub((_q, r) => { r.statusCode = 404; r.end('{}'); }))).kind).toBe('invalid');
    expect((await failure(await hub(json('hello', {})))).kind).toBe('invalid');
    expect((await failure(await hub(json(STATUS, { plants: 'none' })))).kind).toBe('invalid');
    expect((await failure(await hub(json(STATUS, { plants: [{ name: 'x', stale: false }] })))).kind).toBe('invalid');
  });

  it('gives up on a device that wants to switch protocols', async () => {
    const client = await hub(() => undefined, 300);
    server!.on('connection', (s) => s.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n'));
    expect((await failure(client)).kind).toBe('invalid');
  });

  it('stops reading an endless answer', async () => {
    const client = await hub((_req, res) => { res.end('x'.repeat(300_000)); });
    expect((await failure(client)).kind).toBe('invalid');
  });

  it('treats a value of the wrong type as missing', async () => {
    const client = await hub(json(STATUS, { plants: [{ ...PLANT, moisture: '30', temp: null }] }));
    expect((await client.read()).plants[0]).toMatchObject({ moisture: null, temp: null });
  });
});
