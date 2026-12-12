/** SSH remote-target model shared by the target card and deploy flow.
 *  The serve backend owns the SSH connection/tunnel; the project only
 *  stores non-secret connection settings (never passwords or key material). */
export interface RemoteTargetConfig {
  /** whether deploys should use this SSH target automatically */
  enabled?: boolean;
  /** user@host, host, or an OpenSSH config alias */
  destination?: string;
  port?: number;
  /** local path to an identity/private-key file; the file itself is never uploaded */
  identity?: string;
  /** OpenSSH StrictHostKeyChecking=accept-new (trust-on-first-use) */
  acceptNew?: boolean;
  /** remote instance name; isolates ctl/image/state under the remote root */
  name?: string;
}

export interface RemoteProbe {
  agent_version: number;
  root: string;
  uname_machine: string;
  uname_kernel: string;
  pid: number;
  exe_sha256: string;
  artifact_sha: string;
  artifact_file_sha?: string;
  artifact_present: boolean;
  runtime_core: string;
  tplcc_version: string;
  compiler_sha?: string;
  libs_sha: string;
  libs_present?: boolean;
  image_in?: number;
  image_out?: number;
  image_sha: string;
  ctl_present: boolean;
  ctl_path: string;
  freeze_path: string;
  log_path: string;
  bootgen_path: string;
  systemd_user?: boolean;
  supervisor?: string;
  linger?: string;
}

export interface RemoteStatus {
  configured: boolean;
  active: boolean;
  target?: (RemoteTargetConfig & { destination: string }) | null;
  probe?: RemoteProbe | null;
  local?: {
    tplcVersion?: string;
    machine?: string;
    runtimeCore?: string | null;
    runtimeCoreInputs?: string | null;
    runtimeCoreManifest?: string | null;
  };
  effectiveCtl?: string;
  lastError?: string;
  deploy?: {
    log?: string[];
    runtimeCore?: string;
    runtimeCoreInputs?: string;
    runtimeCoreManifest?: string;
    compilerVersion?: string;
    compilerSha256?: string;
  };
}

export function remoteTargetComplete(c: RemoteTargetConfig | undefined): c is RemoteTargetConfig {
  return !!c?.enabled && !!c.destination?.trim();
}

export function sameRemoteTarget(a: RemoteTargetConfig | undefined, b: RemoteTargetConfig | undefined): boolean {
  if (!a || !b) return false;
  return (
    (a.destination ?? '') === (b.destination ?? '') &&
    (a.port ?? 22) === (b.port ?? 22) &&
    (a.identity ?? '') === (b.identity ?? '') &&
    (a.name ?? 'main') === (b.name ?? 'main')
  );
}

export function shortHash(h: string | undefined | null, n = 10): string {
  return h ? h.slice(0, n) : '—';
}
