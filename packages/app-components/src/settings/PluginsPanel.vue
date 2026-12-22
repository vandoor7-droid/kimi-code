<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Button,
  Icon,
  Input,
  SegmentedControl,
  Spinner,
} from '@moonshot-ai/app-ui';
import {
  PLUGIN_RELOAD_ROW_ID,
  PLUGIN_TRASH_ROW_ID,
  PLUGIN_UPDATES_ROW_ID,
  usePlugins,
} from '@moonshot-ai/app-client/composables';
import { connectEventsIfNeeded } from '@moonshot-ai/app-client/client';
import { hostsStore } from '@moonshot-ai/app-client/stores';
import ConfirmDialog from '../dialogs/ConfirmDialog.vue';
import AddPluginDialog from '../extensions/plugins/AddPluginDialog.vue';
import { pluginErrorMessage } from '../extensions/plugins/pluginErrorMessage';
import InstalledPlugins from '../extensions/plugins/InstalledPlugins.vue';
import PluginDetails from '../extensions/plugins/PluginDetails.vue';
import PluginMarketplace from '../extensions/plugins/PluginMarketplace.vue';
import WebBridgeGuideDialog from '../extensions/plugins/WebBridgeGuideDialog.vue';
import { usePluginCapabilityGuides } from '../extensions/plugins/usePluginCapabilityGuides';
import { usePluginDetails, type PluginSourceView } from '../extensions/plugins/usePluginDetails';

const { t, locale } = useI18n();
const {
  state,
  rows,
  refresh,
  reloadPlugins,
  checkForUpdates,
  clearRowErrors,
  busyKey,
  clearTrash,
} = usePlugins({ locale });

const {
  webBridgeGuideOpen,
  webBridgeChecking,
  cuPermissionWaiting,
  onPluginInstalled,
  openWebBridgeGuide,
  closeWebBridgeGuideLater,
  confirmWebBridgeGuideDone,
  selectWebBridgeBrowser,
  requestCuPermissionsFromDetail,
} = usePluginCapabilityGuides(rows);

onMounted(() => {
  clearRowErrors();
  connectEventsIfNeeded();
  void refresh(true);
});

const activeView = ref<PluginSourceView>('installed');
const search = ref('');
const customOpen = ref(false);
const clearTrashOpen = ref(false);
const clearTrashNotice = ref<string>();
const clearTrashBusy = computed(() => state.busy[busyKey(PLUGIN_TRASH_ROW_ID, 'trash')] === true);
const clearTrashError = computed(() => pluginErrorMessage(state.rowErrors[PLUGIN_TRASH_ROW_ID], t));
const reloadBusy = computed(() => state.busy[busyKey(PLUGIN_RELOAD_ROW_ID, 'reload')] === true);
const updatesBusy = computed(() => state.busy[busyKey(PLUGIN_UPDATES_ROW_ID, 'updates')] === true);
const reloadError = computed(() => state.rowErrors[PLUGIN_RELOAD_ROW_ID]);
const updatesError = computed(() => state.rowErrors[PLUGIN_UPDATES_ROW_ID]);
const reloadNotice = ref<string>();
const updatesNotice = computed(() => {
  const result = state.updateCheck;
  if (result === undefined) return undefined;
  return result.tracked === 0
    ? t('settings.plugins.updatesNone')
    : t('settings.plugins.updatesChecked', { count: result.available });
});
const panelRef = ref<HTMLElement | null>(null);

const { selectedRow, openDetails, closeDetails, clearDetails } = usePluginDetails({
  activeView,
  containerRef: panelRef,
  locale,
  onBeforeOpen: () => {
    customOpen.value = false;
  },
});

// Solo keeps third-party plugin management local; there is no hosted Official/Curated marketplace.
const viewOptions = computed(() => [
  { value: 'installed', label: t('settings.plugins.myPlugins') },
  { value: 'marketplace', label: t('settings.plugins.discover') },
]);

function selectView(value: string): void {
  activeView.value = value === 'installed' ? 'installed' : 'marketplace';
}

function requestClearTrash(): void {
  clearTrashNotice.value = undefined;
  clearTrashOpen.value = true;
}

async function confirmClearTrash(): Promise<void> {
  const removed = await clearTrash();
  clearTrashOpen.value = false;
  if (removed === undefined) return;
  clearTrashNotice.value = removed > 0
    ? t('settings.plugins.clearTrashDone', { count: removed })
    : t('settings.plugins.clearTrashNothing');
}

async function onReload(): Promise<void> {
  reloadNotice.value = undefined;
  const summary = await reloadPlugins();
  if (summary === undefined) return;
  reloadNotice.value = summary.errors.length === 0
    ? t('settings.plugins.reloadDone')
    : t('settings.plugins.reloadErrors', {
        count: summary.errors.length,
        errors: summary.errors.map((entry) => `${entry.id}: ${entry.message}`).join('; '),
      });
}

async function onCheckForUpdates(): Promise<void> {
  await checkForUpdates();
}

function onCustomInstalled(): void {
  customOpen.value = false;
  activeView.value = 'installed';
  clearDetails();
}
</script>

<template>
  <section ref="panelRef" class="sec plugins-panel">
    <h3 class="pp-panel-title">{{ t('settings.tabs.plugins') }}</h3>
    <p v-if="hostsStore().hosts.length > 0" class="pp-scope-hint">{{ t('settings.plugins.localOnlyHint') }}</p>

    <template v-if="selectedRow === undefined">
      <div class="pp-toolbar">
        <SegmentedControl
          :model-value="activeView"
          :options="viewOptions"
          size="sm"
          @update:model-value="selectView"
        />
        <div class="pp-tools">
          <div
            class="pp-search"
            :class="{ 'pp-search--hidden': activeView !== 'marketplace' }"
            :aria-hidden="activeView !== 'marketplace'"
            :inert="activeView === 'marketplace' ? undefined : true"
          >
            <Icon name="search" size="sm" class="pp-search-icon" />
            <Input
              v-model="search"
              size="sm"
              :disabled="activeView !== 'marketplace'"
              :placeholder="t('settings.plugins.searchPlaceholder')"
              :aria-label="t('settings.plugins.searchPlaceholder')"
            />
          </div>
          <Button variant="outline" @click="customOpen = true">
            <Icon name="plus" size="md" />
            {{ t('settings.plugins.customInstall') }}
          </Button>
          <Button
            v-if="activeView === 'installed'"
            variant="outline"
            :loading="reloadBusy"
            @click="onReload"
          >
            {{ t('settings.plugins.reload') }}
          </Button>
          <Button
            v-if="activeView === 'installed'"
            variant="outline"
            :loading="updatesBusy"
            @click="onCheckForUpdates"
          >
            {{ t('settings.plugins.checkUpdates') }}
          </Button>
          <Button
            v-if="activeView === 'installed'"
            variant="outline"
            :loading="clearTrashBusy"
            @click="requestClearTrash"
          >
            <Icon name="trash" size="md" />
            {{ t('settings.plugins.clearTrash') }}
          </Button>
        </div>
      </div>
      <AddPluginDialog
        :open="customOpen"
        @close="customOpen = false"
        @installed="onCustomInstalled"
      />
      <p v-if="clearTrashNotice" class="pp-trash-notice" role="status">{{ clearTrashNotice }}</p>
      <p v-else-if="clearTrashError" class="pp-trash-error" role="alert">{{ clearTrashError }}</p>
      <p v-if="reloadNotice" class="pp-trash-notice" role="status">{{ reloadNotice }}</p>
      <p v-else-if="reloadError" class="pp-trash-error" role="alert">{{ reloadError }}</p>
      <p v-if="updatesNotice" class="pp-trash-notice" role="status">{{ updatesNotice }}</p>
      <p v-else-if="updatesError" class="pp-trash-error" role="alert">{{ updatesError }}</p>
      <div v-if="state.catalogError || state.capabilitiesLoadFailed" class="pp-notice" role="status">
        <span>{{ t('settings.plugins.catalogUnavailable') }}</span>
        <Button variant="secondary" @click="refresh(true)">
          {{ t('settings.plugins.retry') }}
        </Button>
      </div>
    </template>

    <div v-if="state.loading && !state.loaded" class="pp-loading">
      <Spinner size="sm" />
      <span>{{ t('common.loading') }}</span>
    </div>

    <div v-else-if="state.error" class="pp-load-error" role="alert">
      <span class="pp-load-error-text">{{ state.error }}</span>
      <Button variant="secondary" @click="refresh(true)">
        {{ t('settings.plugins.retry') }}
      </Button>
    </div>

    <PluginDetails
      v-else-if="selectedRow"
      :row="selectedRow"
      :source-view="activeView"
      :cu-permission-waiting="cuPermissionWaiting"
      @back="closeDetails"
      @installed="onPluginInstalled"
      @open-webbridge-guide="openWebBridgeGuide('detail')"
      @request-cu-permissions="requestCuPermissionsFromDetail"
    />

    <PluginMarketplace
      v-else-if="activeView === 'marketplace'"
      :search="search"
      @details="openDetails"
      @installed="onPluginInstalled"
    />

    <InstalledPlugins
      v-else
      @details="openDetails"
    />

    <ConfirmDialog
      :open="clearTrashOpen"
      :title="t('settings.plugins.clearTrashConfirmTitle')"
      :message="t('settings.plugins.clearTrashConfirmMessage')"
      :confirm-label="t('settings.plugins.clearTrash')"
      :loading="clearTrashBusy"
      variant="danger"
      initial-focus="cancel"
      @update:open="clearTrashOpen = $event"
      @confirm="confirmClearTrash"
      @cancel="clearTrashOpen = false"
    />
    <WebBridgeGuideDialog
      :open="webBridgeGuideOpen"
      :checking="webBridgeChecking"
      @later="closeWebBridgeGuideLater"
      @done="confirmWebBridgeGuideDone"
      @select-browser="selectWebBridgeBrowser"
    />
  </section>
</template>

<style scoped src="./settings-common.css"></style>

<style scoped>
.plugins-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.pp-panel-title {
  margin: 0;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
}

.pp-scope-hint {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}

.pp-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.pp-tools {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.pp-search {
  position: relative;
  width: 200px;
}

.pp-search--hidden {
  visibility: hidden;
}

.pp-search-icon {
  position: absolute;
  top: 50%;
  left: var(--space-3);
  z-index: 1;
  color: var(--color-text-faint);
  pointer-events: none;
  transform: translateY(-50%);
}

.pp-search :deep(.ui-input) {
  padding-left: 30px;
}

.pp-trash-notice,
.pp-trash-error {
  margin: 0;
  font-size: var(--text-xs);
}

.pp-trash-notice {
  color: var(--color-text-muted);
}

.pp-trash-error {
  color: var(--color-danger);
}

.pp-notice,
.pp-load-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-xl);
  background: var(--color-surface-raised);
  font-size: var(--text-xs);
}

.pp-notice {
  color: var(--color-text-muted);
}

.pp-load-error-text {
  color: var(--color-danger);
  font-size: var(--text-sm);
}

.pp-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: var(--space-6) 0;
  color: var(--color-text-muted);
  font-size: var(--text-base);
}
</style>
