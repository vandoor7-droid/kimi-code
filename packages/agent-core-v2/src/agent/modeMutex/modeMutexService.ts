import { IInstantiationService } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { IEventBus } from '#/app/event/eventBus';
import { GoalUpdated } from '#/features/goal/goalOps';
import { IAgentGoalService } from '#/features/goal/goalService';
import { IAgentTowerService } from '#/features/tower/tower';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { IAgentModeMutexService } from './modeMutex';

export class AgentModeMutexService extends Disposable implements IAgentModeMutexService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentTowerService private readonly tower: IAgentTowerService,
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IEventBus eventBus: IEventBus,
  ) {
    super();
    this._register(
      eventBus.subscribe(GoalUpdated, (event) => {
        if (event.snapshot?.status !== 'active') return;
        if (!this.tower.isActive) return;
        void this.dispatcher.dispatch(
          new AgentStatusUpdated({
            agentId: event.agentId,
            towerMode: false,
            towerExitReason: 'mode-mutex',
          }),
        );
        void this.tower.exit('mode-mutex');
      }),
    );
  }

  async beforePlanEnter(): Promise<void> {
    // Plan and tower coexist; only goals are mutually exclusive with tower.
  }

  beforeSwarmEnter(): void {
    // Swarm and tower coexist; only goals are mutually exclusive with tower.
  }

  async beforeTowerEnter(): Promise<void> {
    const goal = this.instantiation.invokeFunction((accessor) =>
      accessor.get(IAgentGoalService),
    );
    if (goal?.getGoal().goal?.status === 'active') {
      await goal.pauseGoal({ reason: 'Paused after tower mode entered' }, 'system');
    }
  }
}
