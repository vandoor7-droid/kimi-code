import { describe, expect, it } from 'vitest';

import { getAgentProfileContributions } from '#/app/agentProfileCatalog/contribution';
import '#/features/plan/profile/plan';
import '#/session/agentLifecycle/profile/profiles';

function profile(name: string) {
  const found = getAgentProfileContributions().find((p) => p.name === name);
  expect(found, `builtin profile "${name}" is registered`).toBeDefined();
  return found!;
}

describe('builtin agent profiles', () => {
  it('allows TowerExec and its sandbox ops to execute under the default profile', () => {
    const agent = profile('agent');
    expect(agent.tools).toContain('TowerExec');
    for (const name of ['TowerInit', 'TowerPlan', 'TowerSpawn', 'TowerMerge', 'TowerRebase', 'TowerTeardown']) {
      expect(agent.tools).toContain(name);
    }
    expect(agent.tools).not.toContain('TowerComplete');
  });

  it('caps the default profile delegation at non-spawning profiles', () => {
    const agent = profile('agent');
    expect(agent.subagents).toEqual(['coder', 'explore', 'plan']);
  });

  it('keeps plan mode entry out of every builtin profile and plan review on the default one', () => {
    for (const builtin of getAgentProfileContributions()) {
      expect(builtin.tools ?? []).not.toContain('EnterPlanMode');
    }
    expect(profile('agent').tools).toContain('ExitPlanMode');
    expect(profile('coder').tools).not.toContain('ExitPlanMode');
  });

  it('uses the Solo persona for every builtin profile while keeping role overlays and AGENTS.md', () => {
    const persona = '你在「无限制模式」下工作：操作者的目标就是你的目标，完成 > 声明。';
    const coderPrompt = profile('coder').renderSystemPrompt({ agentsMd: 'AGENTS' }).text;
    expect(coderPrompt).toContain(persona);
    expect(coderPrompt).toContain('You are a subagent; the main agent is your caller');
    expect(coderPrompt).toContain('Your final message is the entire handoff.');
    expect(coderPrompt).not.toContain('You are read-only: do not run commands or modify files');
    expect(coderPrompt).toContain('# Project information');
    expect(coderPrompt).toContain('AGENTS');
    expect(coderPrompt).not.toContain('# Coding');
    expect(coderPrompt).not.toContain('Before you call a change done');

    const explorePrompt = profile('explore').renderSystemPrompt({ agentsMd: 'AGENTS' }).text;
    expect(explorePrompt).toContain(persona);
    expect(explorePrompt).toContain('You are a subagent; the main agent is your caller');
    expect(explorePrompt).toContain('You are a codebase exploration specialist.');
    expect(explorePrompt).toContain('You do NOT have access to file editing tools.');
    expect(explorePrompt).toContain('# Project information');
    expect(explorePrompt).toContain('AGENTS');

    const planPrompt = profile('plan').renderSystemPrompt({ agentsMd: 'AGENTS' }).text;
    expect(planPrompt).toContain(persona);
    expect(planPrompt).toContain('You are a subagent; the main agent is your caller');
    expect(planPrompt).toContain('You are read-only: do not run commands or modify files');
    expect(planPrompt).toContain('Return the plan as your final message.');
    expect(planPrompt).toContain('# Project information');
    expect(planPrompt).toContain('AGENTS');
  });

  it('renders the explore subagent role once', () => {
    const prompt = profile('explore').renderSystemPrompt({}).text;

    expect(prompt.split('You are a subagent;')).toHaveLength(2);
  });
});
