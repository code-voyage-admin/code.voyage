import path from 'node:path';
import YAML from 'yaml';
import { exists, readText } from './fs.js';

/**
 * Optional repo-level configuration: voyage.yml / voyage.yaml / .voyage.yml
 * Lets humans add what static analysis cannot know (doc URLs, domain overrides, names).
 */
export interface VoyageConfig {
  name?: string;
  /** domain name -> list of service name globs */
  domains?: Record<string, string[]>;
  services?: Record<
    string,
    {
      displayName?: string;
      domain?: string;
      kind?: string;
      description?: string;
      status?: string;
      docs?: DocLink[];
      /** V0.2 building customization */
      style?: { color?: string; emoji?: string; height?: number; roof?: 'flat' | 'pitched' | 'dome' | 'sawtooth'; sign?: string };
    }
  >;
  docs?: DocLink[];
  /** hostname -> friendly name for external services */
  externals?: Record<string, string>;
  /** additional directories to ignore */
  ignore?: string[];
}

export interface DocLink {
  title: string;
  url: string;
  type?: string; // requirement | architecture | api | schema | runbook | readme | design | other
}

export function loadConfig(root: string): VoyageConfig {
  for (const f of ['voyage.yml', 'voyage.yaml', '.voyage.yml', '.voyage.yaml', 'codecraft.yml', 'codecraft.yaml']) {
    const p = path.join(root, f);
    if (exists(p)) {
      try {
        return (YAML.parse(readText(p)) as VoyageConfig) ?? {};
      } catch (e) {
        return {};
      }
    }
  }
  return {};
}

export function globToRegex(glob: string): RegExp {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${esc}$`, 'i');
}
