import { HA_BROKER_DEFAULT, formatMqttUrl, type HaBroker, type HaInstanceConfig } from '../ha';

function cleanHaBroker(saved?: Partial<HaBroker>): HaBroker {
  const merged = { ...HA_BROKER_DEFAULT, ...(saved ?? {}) };
  if (typeof saved?.url !== 'string') merged.url = formatMqttUrl(merged);
  /* access tokens are session state, never part of persisted instance
     configuration */
  merged.haToken = '';
  return merged;
}

function loadHaBroker(): HaBroker {
  try {
    const raw = localStorage.getItem('plc.ha.broker');
    if (raw) return cleanHaBroker(JSON.parse(raw) as Partial<HaBroker>);
  } catch {
    /* corrupt prefs — fall back to defaults */
  }
  return { ...HA_BROKER_DEFAULT };
}

function haTokenKey(id: string): string {
  return `plc.ha.token.${id}`;
}

function cleanHaInstance(x: unknown, idx: number): HaInstanceConfig | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const u = x as Partial<HaInstanceConfig>;
  const id = typeof u.id === 'string' && u.id.trim() ? u.id.trim() : `ha${idx + 1}`;
  const name =
    typeof u.name === 'string' && u.name.trim() ? u.name.trim() : `Home Assistant ${idx + 1}`;
  const url = typeof u.url === 'string' && u.url.trim() ? u.url.trim() : HA_BROKER_DEFAULT.haUrl;
  return { id, name, url, broker: cleanHaBroker(u.broker) };
}

function loadHaInstances(): HaInstanceConfig[] {
  try {
    const raw = localStorage.getItem('plc.ha.instances');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const out = parsed.map(cleanHaInstance).filter((x): x is HaInstanceConfig => !!x);
        const seen = new Set<string>();
        for (const inst of out) {
          while (seen.has(inst.id)) inst.id = `${inst.id}x`;
          seen.add(inst.id);
        }
        if (out.length) return out;
      }
    }
  } catch {
    /* corrupt prefs — migrate below */
  }
  /* pre-multi-instance preference migration: the legacy bus flag and
     scalar URL/broker settings become the default named instance. */
  if (
    localStorage.getItem('plc.ha.bus') === '1' ||
    localStorage.getItem('plc.ha.url') ||
    localStorage.getItem('plc.ha.broker')
  ) {
    return [
      {
        id: 'default',
        name: 'Home Assistant',
        url: localStorage.getItem('plc.ha.url') ?? HA_BROKER_DEFAULT.haUrl,
        broker: loadHaBroker(),
      },
    ];
  }
  return [];
}

function saveHaInstances(instances: HaInstanceConfig[]): void {
  localStorage.setItem(
    'plc.ha.instances',
    JSON.stringify(
      instances.map((i) => ({
        id: i.id,
        name: i.name,
        url: i.url,
        broker: { ...i.broker, haToken: '' },
      })),
    ),
  );
}

export {
  cleanHaBroker,
  loadHaBroker,
  haTokenKey,
  cleanHaInstance,
  loadHaInstances,
  saveHaInstances,
};
