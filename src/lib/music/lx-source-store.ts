/* 落雪（LX Music）自定义音源脚本的存储与元数据解析。
 *
 * 脚本只保存文本，不在服务端执行：Cloudflare Workers 禁止 eval/new Function，
 * 且免费套餐没有 Dynamic Workers。实际执行放在浏览器端的沙箱 Web Worker 里
 * （见 src/lib/music/lx-source-runtime.ts）。
 */
import { db } from '@/lib/db';

export const LX_SOURCE_STORAGE_KEY = 'music.lx.sources';

export interface LxSourceScriptSourceInfo {
  type: string;
  actions: string[];
  qualitys: string[];
}

export interface LxSourceRecord {
  id: string;
  name: string;
  description?: string;
  version?: string;
  author?: string;
  homepage?: string;
  script: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  /** 客户端首次校验后回填：该脚本支持的平台与音质 */
  sources?: Record<string, LxSourceScriptSourceInfo>;
}

export interface LxSourceSummary {
  id: string;
  name: string;
  description?: string;
  version?: string;
  author?: string;
  homepage?: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  sources?: Record<string, LxSourceScriptSourceInfo>;
}

export function toLxSourceSummary(record: LxSourceRecord): LxSourceSummary {
  return {
    id: record.id,
    name: record.name,
    description: record.description,
    version: record.version,
    author: record.author,
    homepage: record.homepage,
    enabled: record.enabled,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    sources: record.sources,
  };
}

function pickHeaderField(header: string, field: string): string | undefined {
  const re = new RegExp(`@${field}[ \\t]+([^\\r\\n]+)`, 'i');
  const match = header.match(re);
  const value = match?.[1]?.trim();
  return value || undefined;
}

export function parseLxSourceMeta(script: string): {
  name: string;
  description?: string;
  version?: string;
  author?: string;
  homepage?: string;
} {
  const header = script.slice(0, 4096);
  return {
    name: pickHeaderField(header, 'name') || '未命名音源',
    description: pickHeaderField(header, 'description'),
    version: pickHeaderField(header, 'version'),
    author: pickHeaderField(header, 'author'),
    homepage: pickHeaderField(header, 'homepage'),
  };
}

function hashScript(script: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < script.length; i++) {
    h ^= script.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function makeLxSourceId(script: string): string {
  return `lx_${hashScript(script)}`;
}

function normalizeRecord(raw: any): LxSourceRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || typeof raw.script !== 'string') return null;
  return {
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name ? raw.name : '未命名音源',
    description: raw.description,
    version: raw.version,
    author: raw.author,
    homepage: raw.homepage,
    script: raw.script,
    enabled: raw.enabled !== false,
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Date.now(),
    sources:
      raw.sources && typeof raw.sources === 'object' ? raw.sources : undefined,
  };
}

export async function listLxSourceRecords(): Promise<LxSourceRecord[]> {
  try {
    const raw = await db.getGlobalValue(LX_SOURCE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeRecord)
      .filter((item): item is LxSourceRecord => !!item);
  } catch (error) {
    console.error('[lx-source-store] 读取落雪音源失败:', error);
    return [];
  }
}

export async function saveLxSourceRecords(records: LxSourceRecord[]): Promise<void> {
  await db.setGlobalValue(LX_SOURCE_STORAGE_KEY, JSON.stringify(records));
}

export async function upsertLxSourceRecord(input: {
  script: string;
  name?: string;
  enabled?: boolean;
  sources?: Record<string, LxSourceScriptSourceInfo>;
}): Promise<LxSourceRecord> {
  const script = input.script.trim();
  if (!script) throw new Error('脚本内容不能为空');
  if (script.length > 512 * 1024) throw new Error('脚本过大（上限 512KB）');

  const meta = parseLxSourceMeta(script);
  const id = makeLxSourceId(script);
  const records = await listLxSourceRecords();
  const now = Date.now();
  const existingIndex = records.findIndex((item) => item.id === id);
  const existing = existingIndex >= 0 ? records[existingIndex] : null;
  const record: LxSourceRecord = {
    id,
    name: (input.name || meta.name || existing?.name || '未命名音源').trim(),
    description: meta.description || existing?.description,
    version: meta.version || existing?.version,
    author: meta.author || existing?.author,
    homepage: meta.homepage || existing?.homepage,
    script,
    enabled: input.enabled ?? existing?.enabled ?? true,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    sources: input.sources || existing?.sources,
  };
  if (existingIndex >= 0) records[existingIndex] = record;
  else records.push(record);
  await saveLxSourceRecords(records);
  return record;
}
