<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, EmptyState, Input } from '@moonshot-ai/app-ui';
import { usePlugins, type PluginViewModel } from '@moonshot-ai/app-client/composables';
import PluginSectionList from './PluginSectionList.vue';

const props = withDefaults(defineProps<{ search?: string }>(), { search: '' });

const emit = defineEmits<{
  details: [row: PluginViewModel];
  installed: [row: PluginViewModel];
}>();

const { t, locale } = useI18n();
const { state, marketplaceRows, setMarketplaceSource } = usePlugins({ locale });

const INDEX_STORAGE_KEY = 'kimi.solo.pluginIndexSource';
const indexInput = ref('');
const indexError = ref<string>();

function readStoredIndex(): string {
  try {
    return globalThis.localStorage?.getItem(INDEX_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function storeIndex(value: string): void {
  try {
    if (value === '') globalThis.localStorage?.removeItem(INDEX_STORAGE_KEY);
    else globalThis.localStorage?.setItem(INDEX_STORAGE_KEY, value);
  } catch {
    // Storage can be unavailable in restricted webviews; the source still works for this session.
  }
}

onMounted(async () => {
  const stored = readStoredIndex();
  indexInput.value = state.catalogSource ?? stored;
  if (stored !== '' && state.catalogSource === null) {
    await setMarketplaceSource(stored);
    if (state.catalogError !== null) indexError.value = state.catalogError;
  }
});

async function loadIndex(): Promise<void> {
  const source = indexInput.value.trim();
  indexError.value = undefined;
  if (source === '') {
    storeIndex('');
    await setMarketplaceSource(null);
    return;
  }
  storeIndex(source);
  await setMarketplaceSource(source);
  if (state.catalogError !== null) indexError.value = state.catalogError;
}

async function clearIndex(): Promise<void> {
  indexInput.value = '';
  indexError.value = undefined;
  storeIndex('');
  await setMarketplaceSource(null);
}

function matchesSearch(row: PluginViewModel): boolean {
  const query = props.search.trim().toLocaleLowerCase();
  if (query === '') return true;
  return [row.displayName, row.shortDescription ?? '']
    .some((value) => value.toLocaleLowerCase().includes(query));
}

const visibleRows = computed(() => marketplaceRows.value.filter(matchesSearch));
const sections = computed(() => [
  { key: 'discover', title: t('settings.plugins.discover'), rows: visibleRows.value },
]);
const hasIndex = computed(() => (state.catalogSource ?? '').trim() !== '');
</script>

<template>
  <div class="pp-view">
    <div class="pp-index">
      <Input
        v-model="indexInput"
        size="sm"
        :placeholder="t('settings.plugins.indexPlaceholder')"
        :aria-label="t('settings.plugins.indexPlaceholder')"
        @keydown.enter.prevent="loadIndex"
      />
      <Button variant="outline" :loading="state.catalogLoading" @click="loadIndex">
        {{ t('settings.plugins.indexLoad') }}
      </Button>
      <Button v-if="hasIndex" variant="secondary" @click="clearIndex">
        {{ t('settings.plugins.indexClear') }}
      </Button>
    </div>
    <p class="pp-index-hint">{{ t('settings.plugins.indexHint') }}</p>
    <p v-if="indexError" class="pp-index-error" role="alert">{{ indexError }}</p>
    <PluginSectionList
      :sections="sections"
      @details="emit('details', $event)"
      @installed="emit('installed', $event)"
    />
    <EmptyState
      v-if="visibleRows.length === 0"
      :title="t(search.trim() ? 'settings.plugins.searchEmpty' : hasIndex ? 'settings.plugins.indexEmpty' : 'settings.plugins.indexNone')"
    />
  </div>
</template>

<style scoped>
.pp-view {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.pp-index {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.pp-index-hint,
.pp-index-error {
  margin: calc(var(--space-2) * -1) 0 0;
  color: var(--color-text-secondary);
  font-size: var(--text-sm);
}

.pp-index-error {
  color: var(--color-danger);
}
</style>
