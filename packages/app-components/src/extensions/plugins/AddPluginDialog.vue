<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppPluginMcpServerInfo, AppPluginSourceInspection } from '@moonshot-ai/app-core/api';
import { Button, Dialog, Input } from '@moonshot-ai/app-ui';
import { CUSTOM_INSTALL_ROW_ID, usePlugins } from '@moonshot-ai/app-client/composables';
import { pluginErrorMessage } from './pluginErrorMessage';

defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: []; installed: [] }>();
const { t } = useI18n();
const { state, inspectSource, startTrackedInstall, cancelTrackedInstall, installOperation, busyKey } = usePlugins();

const source = ref('');
const inspectedSource = ref('');
const inspection = ref<AppPluginSourceInspection>();
const cancelledNotice = ref(false);
const operationActive = computed(() => { const status = installOperation.value?.status; return status === 'queued' || status === 'running' || status === 'cancelling'; });
const inspecting = computed(() => state.busy[busyKey(CUSTOM_INSTALL_ROW_ID, 'inspect')] === true);
const installing = computed(() => state.busy[busyKey(CUSTOM_INSTALL_ROW_ID, 'install')] === true);
const busy = computed(() => inspecting.value || installing.value);
const error = computed(() => pluginErrorMessage(state.rowErrors[CUSTOM_INSTALL_ROW_ID], t));
watch(source, (value) => {
  if (value.trim() !== inspectedSource.value) { inspection.value = undefined; inspectedSource.value = ''; }
});

async function submit(): Promise<void> {
  const value = source.value.trim();
  if (value === '' || busy.value) return;
  const result = await inspectSource(value);
  if (result !== undefined) { inspection.value = result; inspectedSource.value = value; }
}

async function confirmInstall(): Promise<void> {
  const value = source.value.trim();
  if (inspection.value === undefined || value === '' || value !== inspectedSource.value || busy.value) return;
  cancelledNotice.value = false;
  const outcome = await startTrackedInstall(value, inspection.value.digest);
  if (outcome === 'completed') {
    source.value = '';
    inspection.value = undefined;
    inspectedSource.value = '';
    emit('installed');
  } else if (outcome === 'cancelled') {
    cancelledNotice.value = true;
  }
}

async function cancelInstall(): Promise<void> {
  if (!operationActive.value || installOperation.value?.status === 'cancelling') return;
  await cancelTrackedInstall();
}

function inspectAgain(): void { inspection.value = undefined; inspectedSource.value = ''; }
function mcpEndpoint(server: AppPluginMcpServerInfo): string | undefined {
  if (server.transport === 'stdio') {
    if (server.command === undefined) return undefined;
    return [server.command, ...(server.args ?? [])].join(' ');
  }
  return server.url;
}
</script>

<template>
  <Dialog v-if="open" :open="true" :title="t('settings.plugins.customInstall')" size="md" initial-focus="input" :close-on-overlay="!busy" :close-on-esc="!busy" :hide-close="busy" @close="emit('close')">
    <form id="plugin-custom-install-form" class="pp-custom-form" @submit.prevent="submit">
      <Input v-model="source" :disabled="busy || inspection !== undefined" :placeholder="t('settings.plugins.customInstallPlaceholder')" :aria-label="t('settings.plugins.customInstall')" />
      <p class="pp-custom-hint">{{ t('settings.plugins.customInstallHint') }}</p>
      <p v-if="error" class="pp-error" role="alert">{{ error }}</p>
      <p v-if="cancelledNotice && !operationActive" class="pp-operation__cancelled" role="status">{{ t('settings.plugins.installCancelled') }}</p>
      <section v-if="operationActive && installOperation" class="pp-operation" role="status" aria-live="polite">
        <h4 class="pp-operation__title">{{ t('settings.plugins.installProgressTitle') }}</h4>
        <p class="pp-operation__stage">{{ t('settings.plugins.installStage', { stage: installOperation.status === 'cancelling' ? 'cancelling' : installOperation.stage }) }}</p>
        <details class="pp-operation__logs"><summary>{{ t('settings.plugins.installLogs', { count: installOperation.logs.length }) }}</summary><ol><li v-for="(entry, index) in installOperation.logs" :key="index"><code>{{ entry.stage }}</code> {{ entry.message }}</li></ol></details>
        <div><Button type="button" variant="secondary" :disabled="installOperation.status === 'cancelling'" @click="cancelInstall">{{ installOperation.status === 'cancelling' ? t('settings.plugins.installCancelling') : t('settings.plugins.installCancel') }}</Button></div>
      </section>
      <section v-if="inspection" class="pp-inspect" role="region" :aria-label="t('settings.plugins.inspectResultHeading')">
        <h4 class="pp-inspect__title">{{ t('settings.plugins.inspectResultHeading') }}</h4>
        <dl class="pp-inspect__facts">
          <div><dt>Plugin</dt><dd><strong>{{ inspection.displayName }}</strong> <code>{{ inspection.id }}</code></dd></div>
          <div><dt>{{ t('settings.plugins.inspectVersion') }}</dt><dd>{{ inspection.version ?? '—' }}</dd></div>
          <div><dt>{{ t('settings.plugins.inspectAuthor') }}</dt><dd>{{ inspection.authorName ?? t('settings.plugins.inspectNone') }}</dd></div>
          <div><dt>{{ t('settings.plugins.inspectSourceType') }}</dt><dd><code>{{ inspection.source }}</code></dd></div>
          <div><dt>{{ t('settings.plugins.inspectSourceLabel') }}</dt><dd>{{ inspection.sourceLabel }}</dd></div>
          <div v-if="inspection.sourceRef"><dt>{{ t('settings.plugins.inspectResolvedRef') }}</dt><dd><code>{{ inspection.sourceRef }}</code></dd></div>
          <div><dt>{{ t('settings.plugins.inspectDigest') }}</dt><dd><code class="pp-inspect__digest">{{ inspection.digest }}</code></dd></div>
          <div><dt>{{ t('settings.plugins.inspectPlatforms') }}</dt><dd>{{ inspection.platforms.length > 0 ? inspection.platforms.join(', ') : t('settings.plugins.inspectPlatformsNone') }}</dd></div>
        </dl>
        <p v-if="inspection.description" class="pp-inspect__description">{{ inspection.description }}</p>
        <p class="pp-inspect__capabilities">{{ t('settings.plugins.inspectCapabilities') }} · {{ t('settings.plugins.inspectSkills', { count: inspection.skills.length }) }} · {{ t('settings.plugins.inspectApps', { count: inspection.mcpServers.length }) }}</p>
        <p class="pp-inspect__capabilities">{{ t('settings.plugins.inspectAgents', { count: inspection.agentCount }) }} · {{ t('settings.plugins.inspectCommands', { count: inspection.commandCount }) }} · {{ t('settings.plugins.inspectHooks', { count: inspection.hookCount }) }} · {{ t('settings.plugins.inspectSystemPromptBytes', { bytes: inspection.systemPromptBytes }) }} · {{ t('settings.plugins.inspectSkillInstructionsBytes', { bytes: inspection.skillInstructionsBytes }) }}</p>
        <ul v-if="inspection.skills.length > 0 || inspection.mcpServers.length > 0 || inspection.hooks.length > 0" class="pp-inspect__list">
          <li v-for="skill in inspection.skills" :key="'skill-' + skill.name">Skill · {{ skill.name }}</li>
          <li v-for="server in inspection.mcpServers" :key="'mcp-' + server.name">
            <span>MCP · {{ server.name }} · {{ server.transport }}</span>
            <code v-if="mcpEndpoint(server)" class="pp-inspect__endpoint">{{ mcpEndpoint(server) }}</code>
          </li>
          <li v-for="(hook, index) in inspection.hooks" :key="'hook-' + index">
            <span>Hook · <code>{{ hook.event }}</code><template v-if="hook.matcher"> · <code>{{ hook.matcher }}</code></template><template v-if="hook.timeoutSeconds"> · {{ t('settings.plugins.inspectHookTimeout', { seconds: hook.timeoutSeconds }) }}</template></span>
            <code class="pp-inspect__endpoint">{{ hook.command }}</code>
          </li>
        </ul>
        <p v-if="inspection.hooks.length > 0 || inspection.mcpServers.length > 0" class="pp-inspect__capabilities">{{ t('settings.plugins.inspectRedactionHint') }}</p>
        <details v-if="inspection.diagnostics.length > 0" class="pp-inspect__diagnostics">
          <summary>{{ t('settings.plugins.inspectDiagnostics', { count: inspection.diagnostics.length }) }}</summary>
          <ul class="pp-inspect__list"><li v-for="(item, index) in inspection.diagnostics" :key="index">{{ item.severity }} · {{ item.message }}</li></ul>
        </details>
        <p v-else class="pp-inspect__capabilities">{{ t('settings.plugins.inspectDiagnostics', { count: 0 }) }}</p>
        <p v-if="inspection.alreadyInstalled" class="pp-inspect__warn" role="status">{{ t('settings.plugins.inspectAlreadyInstalled') }}</p>
        <p class="pp-inspect__safety">{{ t('settings.plugins.inspectSafety') }}</p>
      </section>
    </form>
    <template #foot>
      <Button variant="secondary" :disabled="busy" @click="emit('close')">{{ t('common.cancel') }}</Button>
      <template v-if="inspection === undefined">
        <Button variant="primary" type="submit" form="plugin-custom-install-form" :loading="inspecting" :disabled="source.trim() === '' || busy">{{ t('settings.plugins.inspectAction') }}</Button>
      </template>
      <template v-else>
        <Button variant="outline" :disabled="busy" @click="inspectAgain">{{ t('settings.plugins.inspectAgain') }}</Button>
        <Button variant="primary" :loading="installing" :disabled="busy || source.trim() !== inspectedSource" @click="confirmInstall">{{ t('settings.plugins.inspectConfirm') }}</Button>
      </template>
    </template>
  </Dialog>
</template>

<style scoped>
 .pp-custom-form { display: flex; flex-direction: column; gap: var(--space-2); min-width: 0; }
 .pp-custom-hint, .pp-error { margin: 0; font-size: var(--text-xs); line-height: var(--leading-relaxed); }
 .pp-custom-hint { color: var(--color-text-faint); }
 .pp-error { color: var(--color-danger); }
 .pp-inspect { display: flex; flex-direction: column; gap: var(--space-2); margin-top: var(--space-2); padding: var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); min-width: 0; }
 .pp-inspect__title { margin: 0; font-size: var(--text-sm); }
 .pp-inspect__facts { display: flex; flex-direction: column; gap: var(--space-1); margin: 0; }
 .pp-inspect__facts > div { display: grid; grid-template-columns: 7rem minmax(0, 1fr); gap: var(--space-2); }
 .pp-inspect__facts dt { color: var(--color-text-muted); }
 .pp-inspect__facts dd { margin: 0; min-width: 0; }
 .pp-inspect__digest { overflow-wrap: anywhere; }
 .pp-inspect__endpoint { display: block; margin-top: var(--space-1); color: var(--color-text-muted); overflow-wrap: anywhere; white-space: pre-wrap; }
 .pp-inspect__description, .pp-inspect__capabilities, .pp-inspect__warn, .pp-inspect__safety { margin: 0; font-size: var(--text-xs); line-height: var(--leading-relaxed); }
 .pp-inspect__capabilities, .pp-inspect__safety { color: var(--color-text-muted); }
 .pp-inspect__warn { color: var(--color-warning); }
 .pp-inspect__list { margin: 0; padding-left: var(--space-4); font-size: var(--text-xs); overflow-wrap: anywhere; }
 .pp-operation { display: flex; flex-direction: column; gap: var(--space-2); margin-top: var(--space-2); padding: var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); }
 .pp-operation__title, .pp-operation__stage { margin: 0; font-size: var(--text-xs); }
 .pp-operation__stage { color: var(--color-text-muted); }
 .pp-operation__logs { font-size: var(--text-xs); }
 .pp-operation__logs ol { margin: var(--space-1) 0 0; padding-left: var(--space-4); overflow-wrap: anywhere; }
 .pp-operation__cancelled { margin: 0; color: var(--color-text-muted); font-size: var(--text-xs); }
</style>
