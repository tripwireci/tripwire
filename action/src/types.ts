export type Provider =
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'aws_bedrock'
  | 'azure_openai'
  | 'mistral'
  | 'cohere';

export type Ecosystem = 'npm' | 'pypi' | 'crates';

export interface DeprecationEntry {
  provider: Provider;
  model_id: string;
  shutdown_date: string;
  deprecated_date?: string | null;
  replacement?: string | null;
  source_url: string;
  notes?: string | null;
}

export interface LicenceFlipEntry {
  ecosystem: Ecosystem;
  package: string;
  from_version: string;
  to_version: string;
  from_licence: string;
  to_licence: string;
  detected_date: string;
  severity: 'high' | 'medium' | 'info';
  source_url: string;
  notes?: string | null;
}

export interface Bundle {
  seed_providers?: string[];
  schema_version: string;
  generated_at: string;
  last_verified: Record<string, string>;
  deprecations: DeprecationEntry[];
  licence_flips: LicenceFlipEntry[];
}

export type Level = 'error' | 'warning' | 'notice';

export interface Finding {
  rule: string;
  level: Level;
  kind: 'model' | 'licence' | 'bundle' | 'licence-key';
  subject: string;
  file?: string;
  line?: number;
  col?: number;
  title: string;
  message: string;
  docsUrl: string;
}

export interface ScanConfig {
  licenceKey: string;
  bundleUrl: string;
  bundlePath: string;
  publicKey: string;
  apiUrl: string;
  warnDays: number[];
  failOnShutdown: boolean;
  failOnLicenceFlip: boolean;
  scanPath: string;
  docsBaseUrl: string;
  today: string;
}
