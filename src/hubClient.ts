import { get } from 'node:http';

export interface Plant {
  id: number;
  name: string;               // '' = unnamed
  temp: number | null;        // °C
  moisture: number | null;    // %
  lux: number | null;
  battery: number | null;     // %
  stale: boolean;             // the hub says: don't take these values as current
}

export interface HubReading { hubId: string; version: string; plants: Plant[] }

/** unreachable: no complete answer. outdated: a hub, but firmware without
 *  hub_id/stale. invalid: something answered that isn't a hub. empty: a hub
 *  that lists no plants although it had some. */
export type HubErrorKind = 'unreachable' | 'outdated' | 'invalid' | 'empty';

export class HubError extends Error {
  constructor(readonly kind: HubErrorKind, message: string) { super(message); }
}

const MAX_ANSWER_BYTES = 64 * 1024;

type Json = Record<string, unknown>;

export class HubClient {
  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs = 8000,
  ) {}

  /** One request after the other: the hub only has a few sockets. */
  async read(): Promise<HubReading> {
    const status = await this.getJson('/api/v1/status');
    if (typeof status.version !== 'string') throw new HubError('invalid', 'the device at this address is not a PlantHub');
    if (typeof status.hub_id !== 'string' || !status.hub_id) throw outdated(status.version);

    const { plants } = await this.getJson('/api/v1/plants');
    if (!Array.isArray(plants)) throw new HubError('invalid', 'the hub sent no plant list');
    const version = status.version;
    return { hubId: status.hub_id, version, plants: plants.map((p) => toPlant(p as Json, version)) };
  }

  private getJson(path: string): Promise<Json> {
    return new Promise((resolve, reject) => {
      const req = get({
        host: this.host, port: this.port, path,
        agent: false,                                   // "Connection: close"
        signal: AbortSignal.timeout(this.timeoutMs),    // for the whole answer
      }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          body += chunk;
          if (body.length > MAX_ANSWER_BYTES) {
            reject(new HubError('invalid', `the answer to ${path} is too long`));
            req.destroy();
          }
        });
        res.on('error', (e) => reject(unreachable(e)));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            reject(new HubError('invalid', `${path} answered with HTTP ${res.statusCode}`));
            return;
          }
          const json = parseObject(body);
          if (json) resolve(json);
          else reject(new HubError('invalid', `the answer to ${path} is not from a PlantHub`));
        });
      });
      req.on('error', (e) => reject(unreachable(e)));
      req.on('upgrade', (_res, socket) => {
        socket.destroy();
        reject(new HubError('invalid', 'the device at this address is not a PlantHub'));
      });
    });
  }
}

function unreachable(e: Error): HubError {
  return new HubError('unreachable', e.name === 'AbortError' || e.name === 'TimeoutError' ? 'no answer in time' : e.message);
}

function outdated(version: string): HubError {
  return new HubError('outdated', `the hub's firmware (${version}) is too old for this plugin, please update the hub`);
}

function parseObject(body: string): Json | null {
  try {
    const json: unknown = JSON.parse(body);
    return typeof json === 'object' && json !== null ? json as Json : null;
  } catch {
    return null;
  }
}

function toPlant(p: Json | null, version: string): Plant {
  if (!p || !Number.isInteger(p.id)) throw new HubError('invalid', 'the hub sent a plant without a number');
  if (typeof p.stale !== 'boolean') throw outdated(version);
  return {
    id: p.id as number,
    name: typeof p.name === 'string' ? p.name : '',
    temp: numberOrNull(p.temp),
    moisture: numberOrNull(p.moisture),
    lux: numberOrNull(p.lux),
    battery: numberOrNull(p.battery),
    stale: p.stale,
  };
}

function numberOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
