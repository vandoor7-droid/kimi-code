<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Switch } from '@moonshot-ai/app-ui';
import type { AppConfig, AppConfigPatch, AppWebSearchConfig } from '../../api/types';

const props = defineProps<{ config?: AppConfig | null; saving?: boolean }>();
const emit = defineEmits<{ updateConfig: [patch: AppConfigPatch] }>();
const { t } = useI18n();

const FREE_IDS = ['bing', 'ddg', 'ddg-lite', 'anysearch'] as const;
const KEYED_IDS = ['exa', 'tavily'] as const;
const DEFAULT_ORDER = ['bing', 'ddg', 'ddg-lite', 'anysearch', 'exa', 'tavily', 'official'];
const DEFAULT_ENABLED = new Set(['bing', 'anysearch']);
const ALL_IDS = [...DEFAULT_ORDER];

const config = computed<AppWebSearchConfig | undefined>(() => props.config?.webSearch);
const orderedIds = computed(() => {
  const saved = config.value?.order ?? DEFAULT_ORDER;
  const known = saved.filter((id, index) => ALL_IDS.includes(id) && saved.indexOf(id) === index);
  return [...known, ...ALL_IDS.filter((id) => !known.includes(id))];
});

function cloneEngines(source?: Record<string, { enabled?: boolean }>): Record<string, { enabled?: boolean }> {
  return Object.fromEntries(Object.entries(source ?? {}).map(([id, value]) => [id, { ...value }]));
}

function current(): AppWebSearchConfig {
  const value = config.value;
  return {
    free: {
      enabled: value?.free?.enabled ?? true,
      ...(value?.free?.engines === undefined ? {} : { engines: cloneEngines(value.free.engines) }),
    },
    ...(value?.keyed === undefined ? {} : { keyed: { engines: cloneEngines(value.keyed.engines) } }),
    official: { enabled: value?.official?.enabled ?? false },
    allowPaidFallback: value?.allowPaidFallback ?? false,
    order: [...orderedIds.value],
  };
}

function save(next: AppWebSearchConfig): void {
  emit('updateConfig', { webSearch: next });
}

function setFreeEnabled(enabled: boolean): void {
  const base = current();
  save({ ...base, free: { ...base.free, enabled } });
}

function setEngineEnabled(id: string, enabled: boolean): void {
  const base = current();
  if ((FREE_IDS as readonly string[]).includes(id)) {
    const engines = cloneEngines(base.free?.engines);
    engines[id] = { ...(engines[id] ?? {}), enabled };
    save({ ...base, free: { enabled: base.free?.enabled ?? true, engines } });
    return;
  }
  if ((KEYED_IDS as readonly string[]).includes(id)) {
    const engines = cloneEngines(base.keyed?.engines);
    engines[id] = { ...(engines[id] ?? {}), enabled };
    save({ ...base, keyed: { engines } });
    return;
  }
  if (id === 'official') save({ ...base, official: { enabled } });
}

function setPaidFallback(enabled: boolean): void {
  save({ ...current(), allowPaidFallback: enabled });
}

function engineEnabled(id: string): boolean {
  if (id === 'official') return config.value?.official?.enabled === true;
  if ((KEYED_IDS as readonly string[]).includes(id)) {
    return config.value?.keyed?.engines?.[id]?.enabled === true;
  }
  const explicit = config.value?.free?.engines?.[id]?.enabled;
  const selected = explicit ?? DEFAULT_ENABLED.has(id);
  return config.value?.free?.enabled !== false && selected;
}

function move(id: string, delta: number): void {
  const order = [...orderedIds.value];
  const index = order.indexOf(id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= order.length) return;
  [order[index], order[target]] = [order[target]!, order[index]!];
  save({ ...current(), order });
}

function engineName(id: string): string {
  if (id === 'official') return t('settings.webSearch.engines.official');
  return ({ bing: 'Bing', ddg: 'DuckDuckGo', 'ddg-lite': 'DuckDuckGo Lite', anysearch: 'AnySearch', exa: 'Exa', tavily: 'Tavily' } as Record<string, string>)[id] ?? id;
}

function engineHint(id: string): string {
  if ((KEYED_IDS as readonly string[]).includes(id)) {
    return t('settings.webSearch.hints.keyed', { env: id === 'exa' ? 'EXA_API_KEY' : 'TAVILY_API_KEY' });
  }
  if (id === 'official') return t('settings.webSearch.hints.official');
  if (id === 'anysearch') return t('settings.webSearch.hints.anysearch');
  return t('settings.webSearch.hints.free');
}

const enabledCount = computed(() => orderedIds.value.filter((id) => engineEnabled(id)).length);
const anyEnabled = computed(() => enabledCount.value > 0);
const diagnostics = computed(() => {
  const notes: string[] = [];
  if (!anyEnabled.value) notes.push(t('settings.webSearch.diagnostics.none'));
  if (config.value?.free?.enabled === false && FREE_IDS.some((id) => config.value?.free?.engines?.[id]?.enabled === true)) {
    notes.push(t('settings.webSearch.diagnostics.freePaused'));
  }
  if (config.value?.allowPaidFallback === true && !KEYED_IDS.some((id) => engineEnabled(id))) {
    notes.push(t('settings.webSearch.diagnostics.paidWithoutKeyed'));
  }
  if (config.value?.allowPaidFallback !== true) notes.push(t('settings.webSearch.diagnostics.paidBlocked'));
  return notes;
});
</script>

<template>
  <div class="ws-settings">
    <section class="sec">
      <h3 class="sec-title">{{ t('settings.webSearch.title') }}</h3>
      <p class="ws-lead">{{ t('settings.webSearch.description') }}</p>
      <div class="settings-group">
        <div class="row">
          <span class="rlabel">
            {{ t('settings.webSearch.freeEnabled') }}
            <span class="hint">{{ t('settings.webSearch.freeEnabledHint') }}</span>
          </span>
          <Switch :model-value="config?.free?.enabled !== false" :label="t('settings.webSearch.freeEnabled')" :disabled="saving" @update:model-value="setFreeEnabled" />
        </div>
        <div class="row">
          <span class="rlabel">
            {{ t('settings.webSearch.allowPaidFallback') }}
            <span class="hint">{{ t('settings.webSearch.allowPaidFallbackHint') }}</span>
          </span>
          <Switch :model-value="config?.allowPaidFallback === true" :label="t('settings.webSearch.allowPaidFallback')" :disabled="saving" @update:model-value="setPaidFallback" />
        </div>
      </div>
    </section>

    <section class="sec">
      <h3 class="sec-title">{{ t('settings.webSearch.channels') }}</h3>
      <p class="ws-lead">{{ t('settings.webSearch.orderHint') }}</p>
      <div class="settings-group">
        <div v-for="(id, index) in orderedIds" :key="id" class="row ws-row">
          <span class="rlabel">
            <span class="ws-name">{{ index + 1 }}. {{ engineName(id) }}</span>
            <span class="hint">{{ engineHint(id) }}</span>
          </span>
          <span class="ws-actions">
            <button type="button" class="ws-move" :aria-label="t('settings.webSearch.moveUp', { name: engineName(id) })" :title="t('settings.webSearch.moveUp', { name: engineName(id) })" :disabled="saving || index === 0" @click="move(id, -1)">↑</button>
            <button type="button" class="ws-move" :aria-label="t('settings.webSearch.moveDown', { name: engineName(id) })" :title="t('settings.webSearch.moveDown', { name: engineName(id) })" :disabled="saving || index === orderedIds.length - 1" @click="move(id, 1)">↓</button>
            <Switch :model-value="engineEnabled(id)" :label="engineName(id)" :disabled="saving || (FREE_IDS.includes(id as never) && config?.free?.enabled === false)" @update:model-value="setEngineEnabled(id, $event)" />
          </span>
        </div>
      </div>
    </section>

    <section class="sec">
      <h3 class="sec-title">{{ t('settings.webSearch.diagnostics.title') }}</h3>
      <div class="settings-group">
        <div class="row ws-status-row">
          <span class="rlabel">
            {{ anyEnabled ? t('settings.webSearch.statusEnabled', { count: enabledCount }) : t('settings.webSearch.statusNone') }}
            <span class="hint">{{ config === undefined ? t('settings.webSearch.notConfigured') : t('settings.webSearch.configured') }}</span>
          </span>
        </div>
        <p v-for="note in diagnostics" :key="note" class="ws-note">{{ note }}</p>
        <p class="hint ws-privacy">{{ t('settings.webSearch.diagnostics.privacy') }}</p>
      </div>
    </section>
  </div>
</template>

<style scoped src="@moonshot-ai/app-components/settings-common.css"></style>
<style scoped>
.ws-settings { min-height: 0; overflow-y: auto; padding-bottom: var(--space-6); }
.ws-lead { margin: 0 0 var(--space-3); color: var(--color-text-secondary); font-size: var(--text-sm); line-height: var(--leading-normal); }
.ws-row { align-items: center; }
.ws-name { font-weight: var(--weight-medium); }
.ws-actions { display: inline-flex; align-items: center; gap: var(--space-2); flex: none; }
.ws-move { width: 26px; height: 26px; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: transparent; color: var(--color-text-secondary); cursor: pointer; }
.ws-move:hover:not(:disabled) { color: var(--color-text); border-color: var(--color-border-hover); }
.ws-move:disabled { opacity: 0.4; cursor: default; }
.ws-status-row .rlabel { white-space: normal; }
</style>