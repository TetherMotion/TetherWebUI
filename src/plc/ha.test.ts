import { describe, expect, it, vi } from 'vitest';
import type { MetaChannel } from './build';
import {
  effectiveDirection,
  HA_BROKER_DEFAULT,
  discoverHa,
  exportBinding,
  formatMqttUrl,
  haEntityParams,
  haGroup,
  haSyncGroup,
  haTransportGroup,
  haUrlParts,
  importBinding,
  kindForDomain,
  linkCode,
  mqttEndpointLabel,
  parseMqttUrl,
  probeHaApi,
  probeMqttBroker,
  signalBinding,
  stLit,
  tyForKind,
  validHvacModes,
  type HaEntity,
} from './ha';

const sensor: HaEntity = {
  entity_id: 'sensor.outdoor_temperature',
  domain: 'sensor',
  object_id: 'outdoor_temperature',
  name: 'Outdoor temperature',
  state: '21.5',
  unit: '°C',
  device_class: 'temperature',
  min: -20,
  max: 50,
  step: 0.5,
  kind: 0,
  direction: 'plc_to_ha',
  supported: true,
  writable: false,
  import_topic: 'homeassistant/sensor/outdoor_temperature/state',
  suggested_var: 'OutdoorTemperature',
};

describe('Home Assistant binding model', () => {
  it('maps domains and types', () => {
    expect(kindForDomain('switch')).toBe(2);
    expect(kindForDomain('input_number')).toBe(3);
    expect(kindForDomain('camera')).toBeUndefined();
    expect(kindForDomain('select')).toBe(8);
    expect(kindForDomain('input_select')).toBe(8);
    expect(kindForDomain('light')).toBe(9);
    expect(kindForDomain('cover')).toBe(10);
    expect(kindForDomain('climate')).toBe(11);
    expect(tyForKind(1)).toBe('BOOL');
    expect(tyForKind(5)).toBe('STRING[63]');
    expect(tyForKind(8)).toBe('STRING[63]');
    expect(tyForKind(9)).toBe('LREAL');
    expect(tyForKind(10)).toBe('LREAL');
    expect(tyForKind(11)).toBe('LREAL');
    expect(tyForKind(7, 'binary_sensor')).toBe('BOOL');
    expect(tyForKind(7, 'sensor')).toBe('LREAL');
  });

  it('builds import and export bindings', () => {
    const imp = importBinding(sensor);
    expect(imp).toMatchObject({
      kind: 7,
      objId: 'outdoor_temperature',
      topic: sensor.import_topic,
      var: 'OutdoorTemperature',
      ty: 'LREAL',
      direction: 'ha_to_plc',
    });
    const exp = exportBinding(sensor, 'Main.PV');
    expect(exp).toMatchObject({
      kind: 0,
      var: 'PV',
      objId: 'outdoor_temperature',
      autoWr: false,
      direction: 'plc_to_ha',
    });
  });

  it('builds signal bindings with inferred kind/name', () => {
    const b = signalBinding('Main.Pump', 'BOOL', 2);
    expect(b.kind).toBe(2);
    expect(b.objId).toBe('pump');
    expect(b.name).toBe('Pump');
    expect(b.var).toBe('Pump');
    expect(b.autoWr).toBe(true);
    expect(b.direction).toBe('both');
  });

  it('renders FB_HaEntity params with ST literals', () => {
    const p = haEntityParams(importBinding(sensor), { ...HA_BROKER_DEFAULT, dev: "o'ven" });
    expect(p.Kind).toBe('7');
    expect(p.Topic).toBe("'homeassistant/sensor/outdoor_temperature/state'");
    expect(p.Dev).toBe("'o''ven'");
    expect(p.Execute).toBe('TRUE');
    expect(stLit("a'b")).toBe("'a''b'");
  });

  it('groups several bindings behind one FB_HaBridge', () => {
    const a = signalBinding('PV', 'LREAL', 0, 'PV', 'degC');
    const b = signalBinding('Pump', 'BOOL', 2, 'Pump');
    const g = haGroup([a, b], HA_BROKER_DEFAULT);
    expect(g.pins.some((p) => p.name === 'br1' && p.type === 'FB_HaBridge')).toBe(true);
    expect(g.signals.map((s) => `${s.name}:${s.kind}`)).toEqual([
      'S1:var_input',
      'S2:var_input',
      'S2_STATE:var_output',
    ]);
    expect(g.code).toContain('br1.CHAN[1].Kind := 0;');
    expect(g.code).toContain('br1.CHAN[2].Kind := 2;');
    expect(g.code).toContain('IF S2 <> last2 THEN br1.CHAN[2].BVal := S2; last2 := S2; END_IF;');
    expect(g.code).toContain('S2_STATE := br1.CHAN[2].BVal;');
    expect(g.code).toContain('br1();');
  });

  it('fans out beyond 16 channels', () => {
    const bs = Array.from({ length: 17 }, (_, i) => signalBinding(`V${i}`, 'LREAL', 0));
    const g = haGroup(bs, HA_BROKER_DEFAULT);
    expect(g.pins.filter((p) => p.name.startsWith('br'))).toHaveLength(2);
    expect(g.code).toContain('br1.CHAN[16].Kind := 0;');
    expect(g.code).toContain('br2.CHAN[1].Kind := 0;');
    expect(g.code).toContain('br2();');
  });

  it('renders select/light/cover/climate channels with their aspects', () => {
    const sel = { ...signalBinding('Mode', 'STRING[63]', 8, 'Mode'), opts: 'off,auto,manual' };
    const lamp = signalBinding('Dimmer', 'LREAL', 9, 'Lamp');
    const shutter = signalBinding('ShutterPos', 'LREAL', 10, 'Shutter');
    const thermo = {
      ...signalBinding('TargetTemp', 'LREAL', 11, 'Thermostat'),
      opts: 'off,heat,cool',
      var2: 'CurrentTemp',
      ty2: 'LREAL',
    };
    const g = haGroup([sel, lamp, shutter, thermo], HA_BROKER_DEFAULT);
    // config: select options, climate modes + initial mode
    expect(g.code).toContain('br1.CHAN[1].Kind := 8;');
    expect(g.code).toContain("br1.CHAN[1].Opts := 'off,auto,manual';");
    expect(g.code).toContain('br1.CHAN[4].Kind := 11;');
    expect(g.code).toContain("br1.CHAN[4].Opts := 'off,heat,cool';");
    expect(g.code).toContain("br1.CHAN[4].Txt := 'off';");
    // input wiring: select text, light brightness + coupling, cover
    // position, climate target on Value2 + current temp on Value
    expect(g.code).toContain('IF S1 <> last1 THEN br1.CHAN[1].Txt := S1; last1 := S1; END_IF;');
    expect(g.code).toContain(
      'IF S2 <> last2 THEN br1.CHAN[2].Value := S2; br1.CHAN[2].BVal := S2 > 0.5; last2 := S2; END_IF;',
    );
    expect(g.code).toContain('br1.CHAN[3].Value := S3');
    expect(g.code).toContain('br1.CHAN[4].Value2 := S4');
    expect(g.code).toContain('br1.CHAN[4].Value := S4_CT;');
    // the CT pin exists as a secondary input
    expect(g.signals.some((s) => s.name === 'S4_CT' && s.kind === 'var_input')).toBe(true);
    // readbacks: select text, light/cover position, climate target
    expect(g.code).toContain('S1_STATE := br1.CHAN[1].Txt;');
    expect(g.code).toContain('S2_STATE := br1.CHAN[2].Value;');
    expect(g.code).toContain('S3_STATE := br1.CHAN[3].Value;');
    expect(g.code).toContain('S4_STATE := br1.CHAN[4].Value2;');
  });

  it('emits Opts in FB_HaEntity params', () => {
    const b = { ...signalBinding('Mode', 'STRING[63]', 8), opts: 'a,b,c' };
    const p = haEntityParams(b, HA_BROKER_DEFAULT);
    expect(p.Opts).toBe("'a,b,c'");
    expect(p.Kind).toBe('8');
  });

  it('uses BVal for a BOOL kind-7 import', () => {
    const door: HaEntity = {
      ...sensor,
      entity_id: 'binary_sensor.door',
      domain: 'binary_sensor',
      object_id: 'door',
      name: 'Door',
      unit: undefined,
      device_class: undefined,
      kind: 1,
      import_topic: 'homeassistant/binary_sensor/door/state',
      suggested_var: 'Door',
    };
    const b = importBinding(door);
    expect(b.ty).toBe('BOOL');
    const g = haGroup([b], HA_BROKER_DEFAULT);
    expect(g.code).toContain('S1 := br1.CHAN[1].BVal;');
  });

  it('calls the shared ha_discover meta-op', async () => {
    const meta = {
      meta: vi.fn(async () => ({ entities: [sensor] })),
    } as unknown as MetaChannel;
    await expect(discoverHa(meta, 'http://ha:8123', 'tok')).resolves.toEqual([sensor]);
    expect(meta.meta).toHaveBeenCalledWith('ha_discover', {
      url: 'http://ha:8123',
      token: 'tok',
    });
  });
});

describe('MQTT broker URLs', () => {
  it('parses plain and TLS MQTT URLs', () => {
    expect(parseMqttUrl('homeassistant.local:1883')).toMatchObject({
      host: 'homeassistant.local',
      port: 1883,
      transport: 1,
      useTls: false,
      endpoint: 'mqtt://homeassistant.local:1883',
    });
    expect(parseMqttUrl('mqtts://user%40ha:p%40ss@broker.example:8883')).toMatchObject({
      host: 'broker.example',
      port: 8883,
      user: 'user@ha',
      pass: 'p@ss',
      hasAuth: true,
      transport: 2,
      useTls: true,
    });
  });

  it('maps https/wss URLs to websocket TLS and preserves the upgrade path', () => {
    const u = parseMqttUrl('https://ha.example:4443/mqtt?ingress=1');
    expect(u).toMatchObject({
      host: 'ha.example/mqtt?ingress=1',
      port: 4443,
      transport: 4,
      useTls: true,
      endpoint: 'https://ha.example:4443/mqtt?ingress=1',
    });
    expect(parseMqttUrl('http://ha.example/mqtt')).toMatchObject({
      host: 'ha.example/mqtt',
      port: 80,
      transport: 3,
      useTls: false,
    });
    expect(parseMqttUrl('ftp://ha.example')).toBeUndefined();
  });

  it('formats migrated endpoint fields and labels without credentials', () => {
    const broker = {
      ...HA_BROKER_DEFAULT,
      host: 'broker.example/mqtt',
      port: 443,
      transport: 4,
      useTls: true,
    };
    expect(formatMqttUrl(broker)).toBe('wss://broker.example:443/mqtt');
    expect(mqttEndpointLabel({ ...broker, url: formatMqttUrl(broker) })).toBe(
      'wss://broker.example:443/mqtt',
    );
    expect(mqttEndpointLabel({ ...broker, url: 'wss://user:secret@broker.example:443/mqtt' })).toBe(
      'wss://broker.example:443/mqtt',
    );
  });

  it('probes the broker through the mqtt_probe meta-op', async () => {
    const result = {
      connected: true,
      detail: 'connected',
      transport: 'wss',
      tls: true,
      mqttVersion: 5,
      elapsedMs: 42,
    };
    const meta = {
      meta: vi.fn(async () => result),
    } as unknown as MetaChannel;
    const broker = {
      ...HA_BROKER_DEFAULT,
      url: 'wss://user:secret@broker.example:443/mqtt',
      host: 'broker.example/mqtt',
      port: 443,
      transport: 4,
      useTls: true,
      user: 'user',
      pass: 'secret',
    };
    await expect(probeMqttBroker(meta, broker)).resolves.toEqual(result);
    expect(meta.meta).toHaveBeenCalledWith(
      'mqtt_probe',
      expect.objectContaining({
        url: 'wss://user:secret@broker.example:443/mqtt',
        user: 'user',
        pass: 'secret',
        transport: 4,
        mqtt_ver: 5,
      }),
    );
  });

  it('probes the REST API through the ha_probe meta-op', async () => {
    const meta = {
      meta: vi.fn(async () => ({
        connected: true,
        detail: 'Home · HTTP 200',
        http: 200,
        elapsed_ms: 17,
      })),
    } as unknown as MetaChannel;
    await expect(probeHaApi(meta, 'http://ha.local:8123', 'tok')).resolves.toEqual({
      connected: true,
      detail: 'Home · HTTP 200',
      http: 200,
      elapsedMs: 17,
    });
    expect(meta.meta).toHaveBeenCalledWith('ha_probe', {
      url: 'http://ha.local:8123',
      token: 'tok',
    });
  });
});

describe('transport selection + readout metadata', () => {
  it('splits ha urls into host/port', () => {
    expect(haUrlParts('http://ha.local:8123')).toEqual({ host: 'ha.local', port: 8123 });
    expect(haUrlParts('http://192.168.1.5')).toEqual({ host: '192.168.1.5', port: 8123 });
    expect(linkCode('mqtt')).toBe(1);
    expect(linkCode('api')).toBe(2);
    expect(linkCode('auto')).toBe(0);
  });

  it('carries discovery metadata into bindings', () => {
    const rich: HaEntity = {
      ...sensor,
      state_class: 'measurement',
      icon: 'mdi:thermometer',
      precision: 1,
    };
    const exp = exportBinding(rich);
    expect(exp.stateClass).toBe('measurement');
    expect(exp.icon).toBe('mdi:thermometer');
    expect(exp.precision).toBe(1);
    expect(exp.entityId).toBe('sensor.outdoor_temperature');
  });

  it('haSyncGroup emits one FB_HaSync per binding with link wiring', () => {
    const b = { ...signalBinding('Main.PV', 'LREAL', 0), stateClass: 'measurement', precision: 1 };
    const broker = {
      ...HA_BROKER_DEFAULT,
      link: 'auto' as const,
      haUrl: 'http://ha.local:8123',
      haToken: 'tok',
    };
    const g = haSyncGroup([b], broker);
    expect(g.pins.some((p) => p.type === 'FB_HaSync')).toBe(true);
    expect(g.code).toContain("sync1.HaHost := 'ha.local';");
    expect(g.code).toContain("sync1.HaToken := 'tok';");
    expect(g.code).toContain('sync1.Link := 0;');
    expect(g.code).toContain("sync1.StatCls := 'measurement';");
    expect(g.code).toContain('sync1.Prec := 1;');
    expect(g.code).toContain('sync1();');
  });

  it('haSyncGroup latches HA commands for bidirectional kinds (AutoWr)', () => {
    const sw = signalBinding('Pump', 'BOOL', 2);
    const g = haSyncGroup([sw], { ...HA_BROKER_DEFAULT, link: 'auto' });
    expect(g.code).toContain('sync1.AutoWr := TRUE;');
    const sns = signalBinding('PV', 'LREAL', 0);
    expect(haSyncGroup([sns], { ...HA_BROKER_DEFAULT, link: 'auto' }).code).not.toContain('AutoWr');
  });

  it('haTransportGroup dispatches on the broker link', () => {
    const b = signalBinding('Main.PV', 'LREAL', 0);
    const mqtt = haTransportGroup([b], { ...HA_BROKER_DEFAULT, link: 'mqtt' });
    expect(mqtt.pins.some((p) => p.type === 'FB_HaBridge')).toBe(true);
    const api = haTransportGroup([b], { ...HA_BROKER_DEFAULT, link: 'api' });
    expect(api.pins.some((p) => p.type === 'FB_HaSync')).toBe(true);
    expect(api.code).toContain('Link := 2;');
  });
});

describe('effectiveDirection — legacy catalog normalization', () => {
  const b = (direction: 'plc_to_ha' | 'ha_to_plc' | 'both', bidirectional?: boolean) =>
    ({ ...signalBinding('KitchenSwitch', 'BOOL', 2), direction, bidirectional }) as never;

  it('an input-role entry is read-only even when direction says both', () => {
    expect(effectiveDirection('input', b('both'))).toBe('ha_to_plc');
  });
  it('the explicit bidirectional flag is honored for inputs', () => {
    expect(effectiveDirection('input', b('both', true))).toBe('both');
  });
  it('an output-role entry publishes PLC→HA', () => {
    expect(effectiveDirection('output', b('both'))).toBe('plc_to_ha');
  });
  it('role-less fragments keep an unambiguous direction, else read-only', () => {
    expect(effectiveDirection(undefined, b('plc_to_ha'))).toBe('plc_to_ha');
    expect(effectiveDirection(undefined, b('ha_to_plc'))).toBe('ha_to_plc');
    expect(effectiveDirection(undefined, b('both'))).toBe('ha_to_plc');
  });
});

describe('validHvacModes', () => {
  it('accepts the real HVACMode set, case-insensitively', () => {
    expect(validHvacModes('off,heat,auto')).toBe(true);
    expect(validHvacModes('OFF, Heat_Cool, fan_only')).toBe(true);
    expect(validHvacModes('emergency_heat,dry')).toBe(true);
  });
  it('rejects anything HA would drop', () => {
    expect(validHvacModes('off,warm')).toBe(false);
    expect(validHvacModes('')).toBe(false);
    expect(validHvacModes('off,,heat')).toBe(false);
  });
});
