<template>
  <div class="fill-page">
    <Teleport v-if="topbarReady" to="#app-topbar-slot">
      <div class="topbar-page">
        <h1 class="topbar-page-title">一键填报</h1>
        <el-tabs :model-value="platform" :before-leave="() => !workspaceBusy" class="fill-platform-tabs" aria-label="填报方式" @update:model-value="selectPlatform">
          <el-tab-pane v-for="name in platformOrder" :key="name" :name="name"
            :label="name === 'hanprint' ? '汉印工时填报' : PLATFORM_TITLES[name]" />
        </el-tabs>
      </div>
    </Teleport>

    <div class="fill-scroll">

      <section class="fill-toolbar" :class="{ 'is-manual': manualMode }">
        <el-radio-group v-model="methods[platform]" class="method-picker" :aria-label="platformTitle + '分配方式'" :disabled="workspaceBusy">
          <el-radio-button value="manual">手动分配</el-radio-button>
          <el-radio-button value="projects">按项目分配</el-radio-button>
        </el-radio-group>
        <div class="fill-group">
          <span class="fill-field-label">填报日期</span>
          <el-date-picker v-model="fillDate" type="date" value-format="YYYY-MM-DD" :clearable="false" :disabled="state.fillReport.submitting" :disabled-date="(d) => d.getTime() > Date.now()" :shortcuts="dateShortcuts" aria-label="填报日期" class="fill-date" />
          <template v-if="!manualMode">
            <span class="fill-field-label period-label">工作时段</span>
            <el-select v-model="startTime" :persistent="false" :clearable="false" :disabled="state.fillReport.submitting" filterable default-first-option placeholder="上班时间" aria-label="上班时间" :title="startTimeTitle" class="fill-start" popper-class="fill-time-popper" @change="pickStartTime">
              <el-option v-for="opt in startTimeOptions" :key="opt.value" :value="opt.value" :label="opt.value" :class="opt.tone ? `is-time-${opt.tone}` : ''" />
            </el-select>
            <span class="time-separator">至</span>
            <el-time-select v-model="endTime" :persistent="false" start="00:00" end="23:30" step="00:30" clearable :disabled="state.fillReport.submitting" class="fill-end" :placeholder="endPlaceholder" aria-label="下班时间，留空使用当前时间" />
          </template>
          <template v-else-if="showsZentao">
            <span class="fill-field-label period-label">总工时</span>
            <el-input class="manual-hours" :class="{ invalid: manualPlan && !manualPlan.hoursValid }"
              :model-value="manualPlan?.hours" :disabled="!manualPlan || manualLoading || workspaceBusy"
              aria-label="当天总工时（小时）" inputmode="decimal" placeholder="小时" @update:model-value="setHours">
              <template #suffix>小时</template>
            </el-input>
          </template>
        </div>
        <span v-if="manualMode" class="manual-hint">{{ showsZentao ? (showsHanprint ? '禅道填工时，汉印同步占比' : '按任务占比换算工时') : '汉印按占比填报，合计需为 100%' }}</span>
        <div v-if="!manualMode" class="fill-toolbar-end">
          <div class="fill-range-tip">
            <span>午休 {{ state.config.zentao?.lunchStart || '12:00' }}–{{ state.config.zentao?.lunchEnd || '13:00' }}</span>
            <span>{{ rangePreview }}</span>
          </div>
          <el-button :type="plan && samePlanDate ? 'default' : 'primary'" class="page-primary" :loading="state.fillReport.running" :disabled="!canGenerate" @click="generate">
            <el-icon><component :is="plan ? 'Refresh' : 'MagicStick'" /></el-icon><span>{{ plan && samePlanDate ? '重新生成' : '生成报告' }}</span>
          </el-button>
        </div>
      </section>

      <div class="fill-notices">
        <el-alert v-if="plan?.timeAllocationError" type="error" :closable="false" show-icon :title="plan.timeAllocationError" />
        <el-alert v-if="showsHanprint && !hanprintConfigured" :type="hanprintOnly || manualMode ? 'warning' : 'info'" :closable="false" show-icon class="binding-warning" :title="hanprintOnly || manualMode ? '请先配置汉印工时账号' : '汉印账号未配置，本次可提交禅道工时'">
          <el-button text @click="emit('navigate', 'fill-settings')">去设置<el-icon><ArrowRight /></el-icon></el-button>
        </el-alert>
        <el-alert v-else-if="showsHanprint && plan?.hpError" type="error" :closable="false" show-icon :title="`汉印数据获取失败 · ${plan.hpError}`" />
        <el-alert v-if="showsZentao && !zentaoConfigured" type="warning" :closable="false" show-icon class="binding-warning" title="请先配置禅道账号">
          <el-button text @click="emit('navigate', 'fill-settings')">去设置<el-icon><ArrowRight /></el-icon></el-button>
        </el-alert>
        <el-alert v-else-if="showsZentao && plan?.ztError" type="error" :closable="false" show-icon :title="`禅道数据获取失败 · ${plan.ztError}`" />
        <el-alert v-if="!manualMode && identitiesMissing" type="info" :closable="false" title="尚未配置本人身份，请到「设置 → 本人身份」添加 Git 账号。" />
        <el-alert v-if="manualMode && manualError" type="error" :closable="false" show-icon :title="manualError" />
        <el-alert v-if="plan && !samePlanDate" type="info" :closable="false" show-icon :title="`当前明细仍为 ${plan.date} 的计划，请重新生成 ${fillDate} 的报告。`" />
        <el-alert v-if="planAccountChanged" type="info" :closable="false" show-icon title="填报账号已变更，请重新生成报告。" />
      </div>

      <KeepAlive :max="3">
        <ManualAllocation v-if="manualPlatform" :key="JSON.stringify([manualPlatform, fillDate, accountScope])"
          :mode="platform" :tasks="manualTasks" :plan="manualPlan" :hp-choices="hpChoices"
          :loading="manualLoading" :submitting="state.fillReport.submitting" @refresh="loadTasks(true)"
          @add="addTask" @remove="removeTask" @percent="setPercent" @edit="editTask" />
      </KeepAlive>

      <div v-if="!manualMode && state.fillReport.running" class="fill-phase" role="status"><el-icon class="is-loading"><Loading /></el-icon><span>正在获取提交并计算工时…</span></div>
      <div v-if="!manualMode && !plan && !state.fillReport.running" class="fill-empty">
        <el-icon><Document /></el-icon>
        <h2>{{ hanprintOnly ? '生成汉印工时草案' : platform === 'zentao' ? '生成禅道工时草案' : '生成双平台工时草案' }}</h2>
        <p>{{ !fillableProjects.some((p) => p.repoCount > 0) ? '在项目中关联 Git 活动源后，即可生成填报报告。' : hanprintOnly ? '从 Git 提交汇总项目工时，选定汉印任务后核对填报占比。' : '从 Git 提交汇总项目工时，核对禅道任务及分配结果。' }}</p>
      </div>

      <div v-if="plan" class="fill-workspace">
        <section class="fill-detail">
          <div class="section-head">
            <h2>项目与任务 <span class="plan-date">{{ plan.date }}</span></h2>
            <div class="detail-selection">
              <span>已选 {{ plan.planned.length }}/{{ dayProjects.length }} 个项目 · {{ plan.commitCount }} 条提交</span>
              <el-popover placement="bottom-end" :width="360" trigger="click">
                <template #reference><el-button text :disabled="!samePlanDate" aria-label="调整填报项目"><el-icon><Filter /></el-icon></el-button></template>
                <div class="project-picker-title">选择填报项目</div>
                <el-select v-model="selectedProjectIds" :disabled="state.fillReport.submitting || state.fillReport.running" multiple filterable collapse-tags collapse-tags-tooltip :max-collapse-tags="2" placeholder="选择要填报的项目" class="project-select">
                  <el-option v-for="p in fillableProjects" :key="p.id" :value="p.id" :label="p.name" :disabled="p.repoCount === 0">
                    <div class="project-option"><span class="project-option-name">{{ p.name }}</span><span class="project-option-meta">{{ p.repoCount === 0 ? '无仓库' : bindings[p.id]?.taskName || '' }}</span></div>
                  </el-option>
                </el-select>
                <p class="bind-hint">调整所选项目会重新计算{{ showsHanprint ? '工时与汉印占比' : '工时' }}。</p>
              </el-popover>
            </div>
          </div>
          <div v-if="dayProjects.length" ref="projectList" class="plan-list">
            <div v-for="p in dayProjects" :key="p.projectId" class="prow" :class="{ unbound: !projectTask(p), 'prow-off': !p.selected, 'is-expanded': expandedProjects.has(p.projectId), 'is-needs-binding': samePlanDate && canBindTask && p.selected && !projectTask(p) }">
              <div class="pline">
                <el-checkbox class="pcheck" :model-value="p.selected" :aria-label="`填报 ${p.projectName}`" :disabled="!samePlanDate || state.fillReport.running || state.fillReport.submitting" @change="(v) => toggleProject(p.projectId, v)" />
                <button class="project-detail-toggle" :aria-expanded="expandedProjects.has(p.projectId)" :aria-label="`${expandedProjects.has(p.projectId) ? '收起' : '展开'} ${p.projectName} 的提交明细`" @click="toggleProjectDetail(p.projectId)">
                  <el-icon aria-hidden="true"><component :is="expandedProjects.has(p.projectId) ? 'ArrowUp' : 'ArrowDown'" /></el-icon>
                  <span class="project-detail-name">
                    <span class="pname">{{ p.projectName }}</span>
                    <span class="pproj">{{ p.commitCount }} 条提交<span v-if="samePlanDate && canBindTask && p.selected && !projectTask(p)" class="unbind-inline-hint"> · 待关联{{ hanprintOnly ? '汉印' : '禅道' }}任务</span></span>
                  </span>
                </button>
                <span class="phours">{{ p.selected ? `${Number(p.hours || 0).toFixed(2)}h` : '未选' }}</span>
                <el-button class="bind-button" :type="!projectTask(p) && p.selected && samePlanDate && canBindTask ? 'warning' : 'default'" :plain="!projectTask(p) && p.selected && samePlanDate && canBindTask" :disabled="!canBindTask || !samePlanDate || state.fillReport.running || state.fillReport.submitting" :title="p.taskName || undefined" @click="openBind(p.projectId)"><el-icon><Link /></el-icon><span>{{ hanprintOnly ? p.taskName || '选择汉印任务' : p.taskId ? `禅道 #${p.taskId}` : '绑定禅道任务' }}</span></el-button>
              </div>
              <div v-if="expandedProjects.has(p.projectId)" class="project-work"><pre class="pwork">{{ p.work }}</pre></div>
            </div>
          </div>
          <div v-else class="collect-hint">{{ plan.identitiesMissing ? '请先配置本人身份' : `${plan.date} 没有你的提交记录，可改选日期后重新生成。` }}</div>
          <p v-if="skippedProjects.length" class="selection-hint">{{ skippedProjects.length }} 个未选项目不计入本次填报。</p>
          <p v-if="dayProjects.length && !plan.planned.length" class="submit-hint">勾选项目后计算工时并生成提交汇总。</p>
        </section>

        <aside class="fill-summary" :class="{ 'is-hanprint': showsHanprint }">
          <div class="summary-head">
            <h2>{{ hanprintOnly ? '汉印占比分配' : platform === 'zentao' ? '禅道工时汇总' : '双平台提交汇总' }}</h2>
            <el-tag v-if="plan.submittedAt" type="success" size="small">已提交</el-tag>
          </div>
          <div class="summary-metrics">
            <div v-if="showsHanprint"><span>汉印总占比</span><strong>{{ hpPercentTotal }}<small>%</small></strong></div>
            <div><span>{{ plan.timeAllocationError ? '最低所需工时' : '预计分配工时' }}</span><strong>{{ totalHours }}<small> h</small></strong></div>
          </div>
          <section v-if="showsHanprint" class="summary-section">
            <h3 v-if="!hanprintOnly">汉印工时</h3>
            <template v-if="plan.hpItems?.length">
              <div v-for="(item, i) in plan.hpItems" :key="i" class="hpline">
                <div class="hp-item-heading"><span>{{ item.TaskName }}</span><strong>{{ item.Percent }}%</strong></div>
                <div class="hp-item-project">{{ item.ProjectName }}<span v-if="isHpExisting(item)" class="update-hint"> · 已填，将更新</span></div>
                <div class="hp-track"><span :style="{ width: item.Percent + '%' }"></span></div>
              </div>
              <p class="summary-empty">{{ plan.hpItems.length }} 条任务<template v-if="hpExistingCount"> · {{ hpExistingCount }} 条将更新</template></p>
            </template>
            <p v-else-if="plan.hpAllocationError" class="submit-hint">{{ plan.hpAllocationError }}</p>
            <p v-else class="summary-empty">{{ hpSummaryEmpty }}</p>
            <p v-if="platform === 'combined' && hanprintConfigured && plan.tasks.length && plan.hpUnmatched?.length" class="submit-hint">未匹配汉印任务，仅写入禅道：#{{ plan.hpUnmatched.join('、#') }}</p>
            <p v-if="plan.hpZeroSkipped" class="summary-empty">{{ plan.hpZeroSkipped }} 个任务占比为 0%，不写入汉印。</p>
          </section>
          <section v-if="showsZentao" class="summary-section">
            <h3 v-if="platform === 'combined'">禅道工时</h3>
            <div v-for="t in plan.tasks" :key="t.taskId" class="sumline">
              <div class="sum-name" :style="{ color: taskColor(t.taskId) }"><i class="task-dot" :style="{ background: taskColor(t.taskId) }" /><span class="task-color">#{{ t.taskId }}</span> {{ t.taskName || '任务已不在「我的任务」列表' }}</div>
              <div class="sum-meta"><span>{{ t.consumed }}h</span><span v-if="t.taskLeft !== null">剩余 {{ t.taskLeft }}h → {{ t.left }}h</span></div>
              <span v-if="t.existingToday?.count" class="update-hint">当日已有 {{ t.existingToday.count }} 条（{{ t.existingToday.consumed }}h），将更新</span>
            </div>
            <p v-if="!plan.tasks.length" class="summary-empty">{{ plan.planned.length ? '关联禅道任务后显示工时汇总。' : '尚未选择填报项目。' }}</p>
          </section>
        </aside>

      </div>

      <section class="fill-history">
        <el-tabs v-model="historyTab" class="history-tabs" aria-label="工时与提交记录">
          <el-tab-pane label="提交记录" name="logs">
            <div class="history-head"><span class="history-meta">本机最近 {{ visibleLogs.length }} 条</span></div>
            <el-alert v-if="logsError" type="error" :closable="false" :title="logsError"><el-button text @click="loadLogs">重试</el-button></el-alert>
            <div ref="logScroll" v-loading="logsLoading" class="submit-log-scroll">
              <table class="submit-log" aria-label="提交记录">
                <thead>
                  <tr>
                    <th>提交时间</th>
                    <th v-if="showsHanprint" class="log-count">汉印</th>
                    <th v-if="showsZentao" class="log-count">禅道</th>
                    <th class="log-count">状态</th>
                    <th>备注</th>
                    <th class="log-action">操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="({ row, status }, index) in visibleLogs" :key="row.at">
                    <td>{{ (row.at || '').slice(0, 19) }}</td>
                    <td v-if="showsHanprint">{{ row.hp?.sent ? `${row.hp.sent} 条` : '—' }}</td>
                    <td v-if="showsZentao">{{ row.tasks?.length || 0 }}/{{ row.ztTotal || 0 }}</td>
                    <td><span class="log-status" :class="status.className">{{ status.text }}</span></td>
                    <td :title="status.error">{{ status.error || '—' }}</td>
                    <td class="log-action">
                      <button :id="'fill-log-action-' + index" type="button" aria-label="提交记录操作" aria-haspopup="menu"
                        :disabled="logActionsDisabled" @click="openLogMenu(row, $event)" @keydown.down.prevent="openLogMenu(row, $event)">
                        <el-icon v-if="resubmitting === row.at || deleting === row.at" class="is-loading"><Loading /></el-icon>
                        <MoreFilled v-else />
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
              <div v-if="!visibleLogs.length" class="history-empty">暂无提交记录，完成填报后会保存在这里。</div>
            </div>
            <el-dropdown v-if="logMenu" ref="logDropdown" :key="logMenu.row.at" :id="logMenu.trigger.id" class="submit-log-menu"
              virtual-triggering :virtual-ref="logMenu.trigger" trigger="click" :disabled="logActionsDisabled"
              @visible-change="visible => { if (!visible) logMenu = null }" @command="runLogAction">
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item v-if="canRetryLog(logMenu.row)" command="retry">重新提交</el-dropdown-item>
                  <el-dropdown-item command="delete" :divided="canRetryLog(logMenu.row)">删除本地记录</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </el-tab-pane>

          <el-tab-pane v-if="showsZentao" label="禅道工时记录" name="zentao" lazy>
            <div class="history-head">
              <span class="history-meta">共 {{ ztRecords.length }} 条 · 绑定与历史任务</span>
              <el-button text :loading="recordsLoading" @click="loadRecords()">刷新</el-button>
            </div>
            <el-alert v-if="recordsError.zentao" type="error" :closable="false" :title="recordsError.zentao" />
            <el-table v-loading="recordsLoading" :data="ztRecords" class="fill-log-table" row-key="key" max-height="280">
              <el-table-column type="expand"><template #default="{ row }"><div class="record-work"><pre class="pwork">{{ row.work }}</pre></div></template></el-table-column>
              <el-table-column label="日期" width="120"><template #default="{ row }">{{ row.date }}</template></el-table-column>
              <el-table-column label="任务" min-width="220" show-overflow-tooltip><template #default="{ row }"><span class="task-cell" :style="{ color: taskColor(row.taskId) }"><i class="task-dot" :style="{ background: taskColor(row.taskId) }" /><span class="task-color">#{{ row.taskId }}</span> {{ row.taskName }}<span v-if="row.status" class="task-status" :class="`is-${row.status}`" :title="statusText(row.status)" :aria-label="statusText(row.status)"><el-icon><component :is="statusIcon(row.status)" /></el-icon></span></span></template></el-table-column>
              <el-table-column label="工时" width="100"><template #default="{ row }">{{ Number(row.consumed || 0).toFixed(2) }}h</template></el-table-column>
              <el-table-column label="说明" min-width="240" show-overflow-tooltip><template #default="{ row }">{{ firstLine(row.work) }}</template></el-table-column>
              <template #empty><div class="history-empty">暂无禅道工时记录</div></template>
            </el-table>
          </el-tab-pane>

          <el-tab-pane v-if="showsHanprint" label="汉印工时记录" name="hanprint" lazy>
            <div class="history-head">
              <span class="history-meta">近 {{ recordsDays }} 天 · 共 {{ hpRecords.length }} 条</span>
              <el-button text :loading="recordsLoading" @click="loadRecords()">刷新</el-button>
            </div>
            <el-alert v-if="recordsError.hanprint" type="error" :closable="false" :title="recordsError.hanprint" />
            <el-table v-loading="recordsLoading" :data="hpRecords" class="fill-log-table" row-key="key" max-height="280">
              <el-table-column label="日期" width="120"><template #default="{ row }">{{ row.date }}</template></el-table-column>
              <el-table-column label="项目" min-width="180" show-overflow-tooltip><template #default="{ row }">{{ row.projectName }}</template></el-table-column>
              <el-table-column label="任务" min-width="220" show-overflow-tooltip><template #default="{ row }"><span class="task-cell"><i class="task-dot" :style="{ background: taskColor(row.taskId) }" /><span class="task-color" :style="{ color: taskColor(row.taskId) }">{{ row.taskName || row.taskId }}</span></span></template></el-table-column>
              <el-table-column label="占比" width="100"><template #default="{ row }">{{ row.percent }}%</template></el-table-column>
              <template #empty><div class="history-empty">暂无汉印工时记录</div></template>
            </el-table>
          </el-tab-pane>
        </el-tabs>
      </section>
    </div>

    <footer v-if="activeDraft" class="fill-actions">
      <span class="action-hint" :class="{ 'is-warning': manualPlan?.issue || (unmatchedCount && samePlanDate) }">{{ actionHint }}</span>
      <el-button :disabled="!canCopy" @click="copyReport"><el-icon><CopyDocument /></el-icon><span>复制报告</span></el-button>
      <el-button :disabled="!canSubmit" @click="submitFill(true)"><el-icon><View /></el-icon><span>预览提交</span></el-button>
      <el-button type="primary" :disabled="!canSubmit || !!activeDraft.submittedAt || activeDraft.partialFailure" :loading="state.fillReport.submitting" @click="submitFill(false)"><el-icon><Position /></el-icon><span>{{ activeDraft.submittedAt ? '已提交' : hanprintOnly ? '提交汉印工时' : platform === 'zentao' ? '提交禅道工时' : '一键提交' }}</span></el-button>
    </footer>

    <el-drawer v-model="bindDialog.visible" :title="hanprintOnly ? '选择汉印任务' : bindDialog.boundTaskId ? '管理任务绑定' : '绑定禅道任务'" size="480px" class="fill-bind-drawer">
      <div class="bind-project-name">{{ bindDialog.projectName }}</div>
      <p class="bind-hint">绑定后在后续填报中自动沿用，可随时更换。</p>
      <el-input v-model="bindSearch" clearable :placeholder="hanprintOnly ? '搜索任务或汉印项目' : '搜索任务名称或编号'" :aria-label="hanprintOnly ? '搜索汉印任务' : '搜索禅道任务'"><template #prefix><el-icon><Search /></el-icon></template></el-input>
      <el-select v-if="!hanprintOnly" v-model="bindStatus" class="bind-status" aria-label="任务状态"><el-option label="全部任务" value="all" /><el-option label="进行中" value="doing" /><el-option label="已完成（近一个月）" value="finished" /></el-select>
      <div v-loading="bindDialog.loading" ref="bindTaskList" class="bind-tasks" role="radiogroup" :aria-label="hanprintOnly ? '汉印任务' : '禅道任务'" @keydown="moveBindTaskFocus">
        <button v-for="t in filteredBindTasks" :key="t.id" type="button" class="bind-task" :class="{ 'is-selected': bindDialog.taskId === t.id }" role="radio" :aria-checked="bindDialog.taskId === t.id" @click="bindDialog.taskId = t.id">
          <span class="task-radio" /><span class="task-description"><strong>{{ hanprintOnly ? t.name : `#${t.id} ${t.name}` }}</strong><span v-if="hanprintOnly" class="task-meta">{{ [t.typeName, t.projectName].filter(Boolean).join(' · ') }}</span><span v-else class="task-meta"><span class="task-status" :class="`is-${t.status || 'unknown'}`" :title="statusText(t.status)" :aria-label="statusText(t.status)"><el-icon><component :is="statusIcon(t.status)" /></el-icon></span>{{ taskMeta(t) }}</span></span>
        </button>
        <p v-if="!bindDialog.loading && !filteredBindTasks.length" class="collect-hint">{{ bindSearch ? '没有匹配的任务' : '当前账号暂无可选任务。' }}</p>
      </div>
      <p v-if="selectedBindTask" class="bind-selection">已选择 {{ selectedBindTask.name }}</p>
      <p v-if="bindDialog.boundTaskId" class="bind-hint">解除绑定后，该项目需重新绑定才能填报。</p>
      <template #footer><el-button v-if="bindDialog.boundTaskId" text type="danger" :disabled="bindingSaving" @click="doUnbind">解除绑定</el-button><el-button :disabled="bindingSaving" @click="bindDialog.visible = false">取消</el-button><el-button type="primary" :loading="bindingSaving" :disabled="!selectedBindTask" @click="doBind"><el-icon><Link /></el-icon><span>{{ hanprintOnly ? '保存关联' : '确认绑定' }}</span></el-button></template>
    </el-drawer>
    <el-dialog v-model="previewDialog.visible" :title="`${platformTitle} · 提交预览`" width="min(720px, 90vw)" top="6vh"><pre class="preview-content">{{ previewDialog.content }}</pre></el-dialog>
  </div>
</template>
<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage } from 'element-plus'
import { state } from '../store'
import { useTopbarReady } from '../composables/useTopbarReady'
import { toPlain } from '../utils/ipc'
import { reposForProject } from '../utils/project-context'
import { useProjects } from '../composables/useProjects'
import { useManualAllocation } from '../composables/useManualAllocation'
import { useFillTime } from '../composables/useFillTime'
import { useFillRecords } from '../composables/useFillRecords'
import { useFillSubmitFeedback } from '../composables/useFillSubmitFeedback'
import { useFillLogs } from '../composables/useFillLogs'
import { useTaskBinding } from '../composables/useTaskBinding'
import { useFillReportText } from '../composables/useFillReportText'
import { useFillSubmit } from '../composables/useFillSubmit'
import ManualAllocation from '../components/ManualAllocation.vue'

const emit = defineEmits(['navigate'])
const { loadProjects } = useProjects()
const topbarReady = useTopbarReady()

const PLATFORM_TITLES = { hanprint: '汉印工时', zentao: '禅道工时', combined: '双平台联报' }
const platformOrder = ref([])
const platform = ref('hanprint')
const methods = ref({ hanprint: 'manual', zentao: 'manual', combined: 'manual' })
// 仅在读取或修改默认方式时置顶对应平台，临时切换不改变页签顺序。
watch(() => state.config.defaultFillMode, (mode) => {
  const [target, method] = String(mode).split('-')
  platform.value = Object.hasOwn(PLATFORM_TITLES, target) ? target : 'hanprint'
  platformOrder.value = [platform.value, ...Object.keys(PLATFORM_TITLES).filter(name => name !== platform.value)]
  // 旧版的禅道和双报配置代表按项目分配，升级后保留原有习惯。
  methods.value[platform.value] = platform.value === 'hanprint'
    ? (mode === 'hanprint-projects' ? 'projects' : 'manual')
    : (method === 'manual' ? 'manual' : 'projects')
}, { immediate: true })
const platformTitle = computed(() => PLATFORM_TITLES[platform.value])
const hanprintOnly = computed(() => platform.value === 'hanprint')
const manualMode = computed(() => methods.value[platform.value] === 'manual')
const showsHanprint = computed(() => platform.value !== 'zentao')
const showsZentao = computed(() => !hanprintOnly.value)
const requestPlatform = computed(() => platform.value === 'combined' ? {} : { platform: platform.value })
const bindingPlatform = computed(() => hanprintOnly.value ? 'hanprint' : 'zentao')
const bindingSaving = ref(false)
const workspaceBusy = computed(() => state.fillReport.running || state.fillReport.submitting || bindingSaving.value)

const selectedProjectIds = computed({
  get: () => state.fillReport.selectedIdsByPlatform[platform.value] || [],
  set: (v) => { state.fillReport.selectedIdsByPlatform[platform.value] = v || [] },
})

// ─── 历史面板页签、当前草案、账号配置与可关联状态（供下方各 composable 注入） ───
const historyTab = ref('logs')
const plan = computed(() => manualMode.value ? null : state.fillReport.plans[platform.value])
const zentaoConfigured = computed(() => {
  const zt = state.config.zentao || {}
  return !!(zt.baseUrl && zt.account && zt.pwdConfigured)
})
const hanprintConfigured = computed(() => {
  const hp = state.config.hanprint || {}
  return !!(hp.baseUrl && hp.account && hp.pwdConfigured)
})
const accountScope = computed(() => JSON.stringify([
  ...(showsHanprint.value ? [state.config.hanprint?.baseUrl, state.config.hanprint?.clientId, state.config.hanprint?.account] : []),
  ...(showsZentao.value ? [state.config.zentao?.baseUrl, state.config.zentao?.account] : []),
]))
const planAccountChanged = computed(() => plan.value?.accountScope != null && plan.value.accountScope !== accountScope.value)
const canBindTask = computed(() => !planAccountChanged.value && (hanprintOnly.value
  ? hanprintConfigured.value && !!plan.value?.hpTaskOptions?.length
  : zentaoConfigured.value))
// ─── 日期与上下班时间（候选、首打卡带出、区间预览）；autoStartTime 与它的触发时机留在视图里 ───
const {
  dateShortcuts, fillDate, startTime, startTimeOptions, pickStartTime, rememberStartTime,
  endTime, endPlaceholder, rangePreview, samePlanDate, effectiveEnd, effectiveCrossDay,
} = useFillTime({ manualMode, plan })
// ─── 工时记录页签 ───
const {
  ztRecords, hpRecords, recordsDays, recordsError, recordsLoading,
  statusText, statusIcon, taskMeta, loadRecords, refreshRecordsIfActive, firstLine,
} = useFillRecords({ historyTab, fillDate, showsHanprint, showsZentao })
// ─── 提交反馈：旧工时清理确认与结果提示（提交、失败重放共用） ───
const { leftoverLines, confirmCleanupLeftovers, showSubmitResult } = useFillSubmitFeedback({ plan })

function selectPlatform(next) {
  if (next === platform.value || workspaceBusy.value) return
  platform.value = next
  historyTab.value = 'logs'
  bindDialog.value.visible = false
  previewDialog.value.visible = false
  expandedProjects.value = new Set()
}
/** 生成/重算进行中收到的重算请求：结束后补跑一次 */
let pendingRecompute = false

/**
 * 按填报日期读北森首打卡，自动带出对应的上班时间档位。
 * 当天手动选过、或已带出过当天的值时跳过；读不到（未连接北森、当天还没有首打卡）时
 * 沿用默认值且不提示——填报不依赖北森。前一天自动带出的值不沿用到新日期。
 */
let firstCardRequest = 0
async function autoStartTime() {
  if (manualMode.value) return
  const date = fillDate.value
  const picked = () => state.fillReport.startTimePickedFor === date && !!state.fillReport.startTime
  if (picked() || state.fillReport.startTimeAuto?.date === date) return
  if (state.fillReport.startTimeAuto || state.fillReport.startTimePickedFor) {
    state.fillReport.startTime = ''
    state.fillReport.startTimePickedFor = ''
    state.fillReport.startTimeAuto = null
  }
  const request = ++firstCardRequest
  let r = null
  try { r = await window.gitReport?.fillFirstCard(date) } catch { return }
  // 请求期间改了日期或手动选了时间：这次结果作废
  if (request !== firstCardRequest || date !== fillDate.value || manualMode.value || picked()) return
  if (!r?.ok || !r.startTime) return
  state.fillReport.startTime = r.startTime
  state.fillReport.startTimePickedFor = ''
  state.fillReport.startTimeAuto = { date, card: r.firstCard }
}
/** 自动带出时悬停可见首打卡原值，便于核对档位取整 */
const startTimeTitle = computed(() => {
  const auto = state.fillReport.startTimeAuto
  return auto && auto.date === fillDate.value ? `北森首打卡 ${auto.card}` : ''
})

const manualPlatform = computed(() => {
  if (!manualMode.value || (showsHanprint.value && !hanprintConfigured.value) || (showsZentao.value && !zentaoConfigured.value)) return ''
  return platform.value
})
const {
  manualPlan, manualTasks, hpChoices, loading: manualLoading, loadError: manualError,
  loadTasks, invalidateTasks, addTask, removeTask, setPercent, setHours, editTask, markSubmitted,
} = useManualAllocation(manualPlatform, fillDate, accountScope)
watch([hanprintConfigured, zentaoConfigured], invalidateTasks, { flush: 'sync' })

// ─── 提交记录面板 ───
const {
  submitLogs, logsLoading, logsError, resubmitting, deleting, logActionsDisabled, visibleLogs,
  logScroll, logDropdown, logMenu, openLogMenu, runLogAction, loadLogs, logStatus, canRetryLog, doResubmit, doDeleteLog,
} = useFillLogs({
  platform, hanprintOnly, workspaceBusy, historyTab, fillDate, manualMode, manualPlan, markSubmitted, loadTasks,
  invalidateTasks, confirmCleanupLeftovers, showSubmitResult, refreshRecordsIfActive, PLATFORM_TITLES,
})
const activeDraft = computed(() => manualMode.value ? manualPlan.value : plan.value)
const identitiesMissing = computed(() => !(state.config.identities || []).length)

/** 可填报项目：附带其覆盖的仓库数（0 时禁止选择） */
const fillableProjects = computed(() =>
  state.projects.items
    .filter((p) => p.localPath)
    .map((p) => ({ ...p, repoCount: reposForProject(p, state.discoveredRepos).length })),
)

const canGenerate = computed(() => !!(!manualMode.value && fillDate.value && !state.fillReport.submitting && !bindingSaving.value && fillableProjects.value.some((p) => p.repoCount > 0)))
const planTimeChanged = computed(() => plan.value && (
  !samePlanDate.value
  || plan.value.rangeStart !== startTime.value || plan.value.rangeEnd !== effectiveEnd()
  || !!plan.value.crossDay !== effectiveCrossDay()
  || plan.value.workConfig?.lunchStart !== (state.config.zentao?.lunchStart || '12:00')
  || plan.value.workConfig?.lunchEnd !== (state.config.zentao?.lunchEnd || '13:00')
))
const canSubmit = computed(() => {
  if (manualMode.value) return !!manualPlan.value?.valid && !workspaceBusy.value
  const p = plan.value
  if (!p || workspaceBusy.value || planTimeChanged.value || planAccountChanged.value || p.bindingChanged || p.timeAllocationError || unmatchedCount.value) return false
  if (hanprintOnly.value) return hanprintConfigured.value && !p.hpError && !p.hpAllocationError && !!p.hpItems?.length
  return zentaoConfigured.value && !p.ztError && !!p.tasks.length && (!showsHanprint.value || !p.hpAllocationError)
})
const canCopy = computed(() => manualMode.value
  ? !!manualPlan.value?.valid
  : plan.value?.planned.length && !state.fillReport.running && !planTimeChanged.value && !planAccountChanged.value && !plan.value.bindingChanged)
function projectTask(project) {
  return hanprintOnly.value ? project.taskKey : project.taskId
}
const unmatchedCount = computed(() => dayProjects.value.filter((p) => p.selected && !projectTask(p)).length)
const hpSummaryEmpty = computed(() => {
  if (!hanprintConfigured.value) return '配置汉印账号后即可计算占比。'
  if (hanprintOnly.value && unmatchedCount.value && !plan.value?.hpError) {
    return plan.value?.hpTaskOptions?.length ? '为已选项目关联汉印任务后，即可计算占比。' : '当前汉印账号暂无可选任务。'
  }
  return '暂无可填报的占比条目。'
})
const actionHint = computed(() => {
  if (manualMode.value) {
    const draft = manualPlan.value
    if (draft?.submittedAt) return `${draft.submittedAt} 已提交`
    if (draft?.partialFailure) return '禅道已提交，请在提交记录中重试汉印'
    if (draft?.rows.some((row) => row.percent === '')) return '请填写每项任务的占比'
    if (draft?.issue) return draft.issue
    if (showsZentao.value) {
      if (!draft?.rows.length) return '从最近填报或任务列表中选择禅道任务'
      return `禅道 ${draft.rows.length} 项 · ${draft.hours} 小时${showsHanprint.value ? '　汉印 ' + draft.hpShares.length + ' 项 · ' + draft.total + '%' : ''}`
    }
    return '考勤系统次日凌晨回填实际工时'
  }
  if (!samePlanDate.value) return '请为当前日期重新生成草案'
  if (planAccountChanged.value) return '请按当前账号重新生成草案'
  if (planTimeChanged.value) return '请核对工作时段与草案'
  if (plan.value?.bindingChanged) return '任务关联已更新，请重新生成草案'
  if (plan.value?.partialFailure) return '部分工时已提交，可在提交记录中重试'
  if (plan.value?.submittedAt) return `${plan.value.submittedAt} 已提交`
  if (unmatchedCount.value) return `${unmatchedCount.value} 个项目待关联任务`
  return hanprintOnly.value ? '考勤系统次日凌晨回填实际工时' : ''
})
/** 当天有提交的全部项目（生成报告后由主进程带回），勾选决定哪些计入填报 */
const dayProjects = computed(() => {
  const p = plan.value
  if (!p) return []
  return Array.isArray(p.dayProjects) ? p.dayProjects : p.planned
})
const skippedProjects = computed(() => dayProjects.value.filter((p) => !p.selected))
const projectList = ref(null)
const expandedProjects = ref(new Set())
watch(() => [platform.value, ...dayProjects.value.map((p) => p.projectId)].join(','), () => {
  const ids = new Set(dayProjects.value.map((p) => p.projectId))
  const next = new Set([...expandedProjects.value].filter((id) => ids.has(id)))
  expandedProjects.value = next
}, { immediate: true })
function toggleProjectDetail(projectId) {
  const next = new Set(expandedProjects.value)
  next.has(projectId) ? next.delete(projectId) : next.add(projectId)
  expandedProjects.value = next
}
const totalHours = computed(() =>
  plan.value ? (Math.round(plan.value.planned.reduce((s, p) => s + p.hours, 0) * 100) / 100).toFixed(2) : '0.00',
)
const hpPercentTotal = computed(() =>
  plan.value && Array.isArray(plan.value.hpItems)
    ? plan.value.hpItems.reduce((s, item) => s + (item.Percent || 0), 0)
    : 0,
)
const hpExistingCount = computed(() => {
  const p = plan.value
  if (!p || !Array.isArray(p.hpExisting) || !Array.isArray(p.hpItems)) return 0
  return p.hpItems.filter(isHpExisting).length
})
const ztExistingCount = computed(() =>
  plan.value ? (plan.value.tasks || []).filter((t) => t.existingToday && t.existingToday.count).length : 0,
)

function isHpExisting(item) {
  const p = plan.value
  if (!p || !Array.isArray(p.hpExisting)) return false
  return p.hpExisting.some((record) => {
    const matchesTask = (candidate) => record.taskId === String(candidate.TaskId)
      && (record.projectType == null || Number(record.projectType) === Number(candidate.ProjectType))
    if (!matchesTask(item)) return false
    return record.projectId == null
      ? p.hpItems.filter(matchesTask).length === 1
      : String(record.projectId) === String(item.ProjectId)
  })
}

/**
 * 勾选变化 → 按新的项目子集重算工时与汉印占比（复用上次采集，不重复跑 git 与平台接口）。
 * 与当前计划一致的选择（含计划写回）直接跳过，避免自我触发。
 */
watch(
  () => state.fillReport.selectedIdsByPlatform[platform.value],
  (v) => {
    if (!plan.value || !Array.isArray(v)) return
    if (JSON.stringify(v) === JSON.stringify(plan.value.selectedIds || [])) return
    recomputePlan()
  },
)

/** 只在同一天复用采集。若切页中断了防抖或改过午休，重新进入时补算。 */
let timeWatchTimer = null
watch([platform, manualMode, fillDate, startTime, endTime, () => state.config.zentao?.lunchStart, () => state.config.zentao?.lunchEnd], () => {
  clearTimeout(timeWatchTimer)
  if (manualMode.value) return
  if (state.fillReport.running) { pendingRecompute = true; return }
  if (!samePlanDate.value || !planTimeChanged.value) return
  timeWatchTimer = setTimeout(() => {
    if (planTimeChanged.value) recomputePlan()
  }, 300)
}, { immediate: true })
onBeforeUnmount(() => {
  firstCardRequest += 1
  clearTimeout(timeWatchTimer)
})

// 只有按项目计算工时的方式才需要工作时段、Git 活动源和任务绑定。
watch([manualMode, fillDate], ([manual]) => {
  if (manual) firstCardRequest++
  else void autoStartTime()
}, { immediate: true })
onMounted(loadLogs)

// ─── 项目与平台任务的关联 ───
const {
  bindingsByPlatform, bindings, bindDialog, bindSearch, bindStatus, bindTaskList, selectedBindTask,
  filteredBindTasks, moveBindTaskFocus, openBind, doBind, unbindProject, doUnbind,
} = useTaskBinding({
  platform, bindingSaving, workspaceBusy, manualMode, bindingPlatform, plan, dayProjects, canBindTask, projectTask,
  showsZentao, hanprintOnly, loadProjects, recomputePlan, generate,
})

/**
 * 同一个任务在提交汇总与记录里的颜色一致。
 * 颜色按当前已知任务 ID 升序分配，最多 8 色循环；
 * 任务集合不变时分配结果稳定，切换页签不会换色。
 */
const TASK_COLOR_COUNT = 8
const taskColorMap = computed(() => {
  const ids = new Set()
  const add = (value) => {
    const id = String(value ?? '')
    if (id) ids.add(id)
  }
  for (const b of Object.values(bindings.value || {})) add(b && b.taskId)
  for (const t of plan.value?.tasks || []) add(t.taskId)
  for (const item of plan.value?.hpItems || []) add(item.TaskId)
  for (const p of dayProjects.value) add(p.taskId)
  for (const r of ztRecords.value) add(r.taskId)
  for (const r of hpRecords.value) add(r.taskId)
  const map = new Map()
  for (const [i, id] of [...ids].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).entries()) {
    map.set(id, i % TASK_COLOR_COUNT)
  }
  return map
})

function taskColor(taskId) {
  const index = taskColorMap.value.get(String(taskId ?? ''))
  return `var(--task-c${(index === undefined ? 0 : index) + 1})`
}

/** 传给主进程的项目清单：全部可填报项目（生成阶段不再要求先勾选） */
function allProjectsPayload() {
  return fillableProjects.value
    .filter((p) => p.repoCount > 0)
    .map((p) => ({ id: p.id, name: p.name, repos: reposForProject(p, state.discoveredRepos).map((r) => r.path) }))
}

/** 写入计划结果；selectedIds 落定为显式数组（此后不再套用默认选中） */
function applyPlan(r) {
  state.fillReport.plans[platform.value] = { ...r, accountScope: accountScope.value }
  if (Array.isArray(r.selectedIds)) selectedProjectIds.value = r.selectedIds
  bindingsByPlatform.value[bindingPlatform.value] = { ...bindings.value, ...r.bindings }
}

/** 勾选/取消勾选某个项目（明细行复选框与顶部下拉共用同一份选择） */
function toggleProject(projectId, checked) {
  const current = selectedProjectIds.value
  selectedProjectIds.value = checked
    ? [...new Set([...current, projectId])]
    : current.filter((id) => id !== projectId)
}

/**
 * 用「当前工具条时间 + 上次采集的数据」重算工时与汉印占比（不重跑 git 与平台接口）。
 * 勾选项目与上下班时间的改动都走这里：两处口径必须一致，否则改完时间再勾项目会退回旧工时。
 */
async function recomputePlan() {
  const p = plan.value
  if (!samePlanDate.value || planAccountChanged.value) return
  if (state.fillReport.submitting || bindingSaving.value) return
  // 生成/重算进行中：记下待跑标记，结束后补跑，避免调整被静默吞掉
  if (state.fillReport.running) { pendingRecompute = true; return }
  const scope = accountScope.value
  state.fillReport.running = true
  try {
    const payload = {
      ...requestPlatform.value,
      date: p.date,
      startTime: startTime.value,
      endTime: effectiveEnd(), // 终点留空时沿用计划里的终点，不随重算时刻漂移
      projects: allProjectsPayload(),
      selectedIds: selectedProjectIds.value,
      reuse: true, // 复用上次采集：改时间 / 改勾选都不重跑 git / 禅道 / 汉印
    }
    if (!endTime.value) payload.crossDay = effectiveCrossDay()
    const r = await window.gitReport.fillPlan(toPlain(payload))
    if (payload.date !== fillDate.value || scope !== accountScope.value) return
    if (r.ok) applyPlan(r)
    else failRecompute(r.error)
  } catch (err) {
    failRecompute(err && err.message)
  } finally {
    state.fillReport.running = false
    if (pendingRecompute) { pendingRecompute = false; recomputePlan() }
  }
}

/**
 * 重算失败：勾选回退到计划里的口径并提示。
 * 不回退会留下「界面工时/占比是旧值、勾选是新值」的状态，提交时按 plan 取数，
 * 用户以为改掉了实际没有——填报数据直接落到平台，不能静默。
 */
function failRecompute(reason) {
  const current = plan.value
  if (current && Array.isArray(current.selectedIds)) selectedProjectIds.value = [...current.selectedIds]
  ElMessage.error(`重算失败，已保留上次计划${reason ? `：${reason}` : ''}`)
}

async function generate() {
  if (manualMode.value || workspaceBusy.value) return
  const date = fillDate.value
  const mode = platform.value
  // 页面开着放了一天才来生成：先把当天刚打上的首打卡带进上班时间
  await autoStartTime()
  if (date !== fillDate.value || platform.value !== mode || manualMode.value || workspaceBusy.value) return
  rememberStartTime(startTime.value)
  const scope = accountScope.value
  pendingRecompute = false
  state.fillReport.running = true
  try {
    const payload = {
      ...requestPlatform.value,
      date,
      startTime: startTime.value,
      endTime: endTime.value,
      projects: allProjectsPayload(),
      selectedIds: state.fillReport.selectedIdsByPlatform[mode], // null 时默认勾选当天有提交的项目
    }
    const r = await window.gitReport.fillPlan(toPlain(payload))
    if (payload.date !== fillDate.value || scope !== accountScope.value) return
    if (!r.ok) {
      ElMessage.error(r.error || '生成失败')
      return
    }
    applyPlan(r)
    if (!r.dayProjects.length && !r.identitiesMissing) {
      ElMessage.warning(`${r.date} 没有你的提交记录`)
    }
  } catch (e) {
    ElMessage.error(`生成失败：${e?.message || e}`)
  } finally {
    state.fillReport.running = false
    // 生成期间改过时间/勾选：按当前的工具条取值补算一次
    if (pendingRecompute) { pendingRecompute = false; recomputePlan() }
  }
}

// ─── 活动报告文本 ───
const { manualReportText, buildReportText, copyReport } = useFillReportText({ activeDraft, platformTitle, showsHanprint, showsZentao, totalHours })
// ─── 提交与预览 ───
const { previewDialog, submitFill } = useFillSubmit({
  platform, showsZentao, showsHanprint, activeDraft, canSubmit, requestPlatform, fillDate, historyTab, totalHours,
  hpPercentTotal, ztExistingCount, hpExistingCount, markSubmitted, invalidateTasks, refreshRecordsIfActive, loadLogs,
  confirmCleanupLeftovers, showSubmitResult, manualReportText, leftoverLines,
})
</script>

<style scoped>
.fill-page { display: flex; flex-direction: column; height: 100%; min-height: 0; padding: 0; color: var(--brand-text); background: var(--brand-bg); }
/* 任务配色（同一任务同一颜色）；深色主题用更亮的一档，保证表内文字可读 */
.fill-page {
  --task-c1: #2f6bd8;
  --task-c2: #1f8a4c;
  --task-c3: #a9670f;
  --task-c4: #8b3fd1;
  --task-c5: #0d7d8a;
  --task-c6: #c2410c;
  --task-c7: #a2135e;
  --task-c8: #4d6b23;
}
:root[data-theme='dark'] .fill-page {
  --task-c1: #7aa7ff;
  --task-c2: #6fd39a;
  --task-c3: #e0b06a;
  --task-c4: #c79bf5;
  --task-c5: #5fc9d6;
  --task-c6: #f0a06a;
  --task-c7: #f08bbd;
  --task-c8: #b6d17a;
}
.task-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; vertical-align: 1px; }
.sum-name .task-dot { margin-right: 8px; }
.fill-page .topbar-page, .topbar-page { display: flex; align-items: center; gap: 16px; width: 100%; }
.page-primary .el-icon, .fill-actions .el-button .el-icon, .bind-button .el-icon { margin-right: 8px; }
.fill-scroll { flex: 1; min-height: 0; overflow: auto; scrollbar-gutter: stable; padding: 14px 24px 0; }
.fill-platform-tabs { margin: 0 0 0 auto; flex-shrink: 0; -webkit-app-region: no-drag; }
.fill-platform-tabs :deep(.el-tabs__header) { margin: 0; }
.fill-platform-tabs :deep(.el-tabs__content) { display: none; }
.fill-platform-tabs :deep(.el-tabs__item) { height: 64px; line-height: 64px; padding: 0 14px; font-weight: 400; }
.fill-platform-tabs :deep(.el-tabs__item:focus),
.fill-platform-tabs :deep(.el-tabs__item:focus-visible) { outline: none; }
.fill-platform-tabs :deep(.el-tabs__item:hover) { color: var(--accent-strong); }
.fill-platform-tabs :deep(.el-tabs__item.is-active) { color: var(--accent-strong); font-weight: 600; }
.fill-platform-tabs :deep(.el-tabs__active-bar) { height: 2.5px; background-color: var(--accent-strong); transition: none; }
.fill-platform-tabs :deep(.el-tabs__nav-wrap::after) { display: none; }
.fill-toolbar { display: flex; align-items: center; gap: 12px 20px; min-height: 64px; flex-wrap: wrap; padding: 12px 16px; margin-bottom: 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
.fill-toolbar.is-manual { min-height: 54px; padding: 10px 16px; margin-bottom: 12px; }
.manual-hint { margin-left: auto; color: var(--text-muted); font-size: 12px; }
.manual-hours { width: 100px; }
.manual-hours.invalid :deep(.el-input__wrapper) { box-shadow: inset 0 0 0 1px var(--danger); }
@media (max-height: 815px) {
  .fill-scroll { padding-top: 8px; }
  .fill-toolbar.is-manual { min-height: 48px; padding: 7px 12px; margin-bottom: 7px; }
}
.method-picker :deep(.el-radio-button.is-active .el-radio-button__inner) { background: var(--accent-soft); color: var(--accent-strong); border-color: var(--accent-strong); box-shadow: -1px 0 0 0 var(--accent-strong); }
.fill-group, .fill-toolbar-end { display: flex; align-items: center; gap: 10px; min-width: 0; }
.fill-toolbar-end { flex: 1; min-width: 240px; justify-content: flex-end; }
.fill-field-label { color: var(--brand-text); font-size: 12px; font-weight: 550; white-space: nowrap; }
.period-label { margin-left: 8px; }
.fill-group :deep(.fill-date.el-date-editor) { width: 132px; }
.fill-group .fill-start { width: 94px; }
.fill-group .fill-end { width: 124px; }
.time-separator, .fill-range-tip { color: var(--text-muted); font-size: 12px; white-space: nowrap; }
.fill-range-tip { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 2px 10px; text-align: right; line-height: 1.5; }
.fill-notices { display: flex; flex-direction: column; gap: 8px; }
.fill-notices:empty { display: none; }
.fill-notices :deep(.el-alert) { min-height: 40px; padding: 8px 12px; }
.binding-warning :deep(.el-alert__content) { display: flex; align-items: center; justify-content: space-between; flex: 1; gap: 12px; }
.binding-warning :deep(.el-alert__description) { margin: 0; }
.binding-warning .el-button { height: 24px; padding: 0; }
.fill-phase { display: flex; align-items: center; gap: 12px; padding: 24px 0; font-size: 13px; color: var(--text-muted); }
.fill-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 200px; padding: 24px; margin-top: 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); text-align: center; }
.fill-empty > .el-icon { color: var(--accent-strong); background: var(--accent-soft); width: 44px; height: 44px; border-radius: 12px; font-size: 22px; margin-bottom: 14px; }
.fill-empty h2 { margin: 0; font-size: 17px; font-weight: 650; }
.fill-empty p { margin: 8px 0 0; color: var(--text-muted); font-size: 13px; line-height: 1.65; }
.fill-workspace { display: grid; grid-template-columns: minmax(0, 1.16fr) minmax(280px, 0.84fr); align-items: start; gap: 16px; margin: 14px 0 20px; }
.fill-detail, .fill-summary { min-width: 0; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
.fill-detail { padding: 4px 16px 12px; }
.section-head { display: flex; align-items: center; justify-content: space-between; min-height: 50px; gap: 12px; border-bottom: 1px solid var(--line); }
.section-head h2, .fill-summary h2 { margin: 0; font-size: 14px; font-weight: 650; }
.plan-date { color: var(--text-muted); font-size: 11px; font-weight: 400; margin-left: 8px; }
.detail-selection { display: flex; align-items: center; gap: 4px; min-width: 0; color: var(--text-muted); font-size: 12px; }
.detail-selection > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.detail-selection .el-button { padding: 4px; width: 28px; }
.project-picker-title { font-weight: 600; font-size: 13px; margin-bottom: 12px; color: var(--brand-text); }
.project-select { width: 100%; }
.project-option { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.project-option-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.project-option-meta { color: var(--text-muted); font-size: 11px; }
.prow { border-bottom: 1px solid var(--line-soft); border-radius: 6px; transition: background-color 0.2s ease, box-shadow 0.2s ease; }
.prow:last-child { border-bottom: 0; }
.prow.is-needs-binding { background-color: var(--el-color-warning-light-9); }
.unbind-inline-hint { color: var(--el-color-warning-dark-2, var(--el-color-warning)); font-weight: 500; }
.prow .bind-button:focus-visible { outline: 2px solid var(--el-color-warning); outline-offset: 2px; }
.pline { display: flex; align-items: center; gap: 10px; min-height: 62px; }
.prow-off .pname, .prow-off .phours { color: var(--text-muted); }
.pcheck { margin: 0; flex-shrink: 0; }
.project-detail-toggle { display: flex; align-items: center; gap: 8px; border: 0; background: none; padding: 8px 0; color: inherit; flex: 1; min-width: 0; text-align: left; cursor: pointer; font: inherit; border-radius: 4px; }
.project-detail-toggle > .el-icon { flex-shrink: 0; color: var(--text-muted); }
.project-detail-name { min-width: 0; }
.project-detail-toggle:hover .pname { color: var(--accent-strong); }
.project-detail-toggle:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: 4px; }
.pname { display: block; font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pproj { display: block; margin-top: 4px; font-size: 11px; color: var(--text-muted); }
.phours { font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
.bind-button { flex-shrink: 0; max-width: 42%; min-width: 0; }
.bind-button :deep(> span), .bind-button :deep(> span > span) { min-width: 0; }
.bind-button :deep(> span > span) { overflow: hidden; text-overflow: ellipsis; }
.project-work { margin: 0 0 12px 26px; padding: 10px 12px; background: var(--surface-subtle); border-radius: 6px; }
.pwork { margin: 0; font: inherit; font-size: 12px; line-height: 1.8; color: var(--text-muted); white-space: pre-wrap; overflow-wrap: anywhere; }
.selection-hint, .summary-empty, .bind-hint, .history-meta { color: var(--text-muted); font-size: 12px; line-height: 1.6; }
.selection-hint { margin: 12px 0 0; }
.fill-summary { overflow: hidden; }
.summary-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 16px; }
.summary-metrics { display: flex; margin: 0 16px 4px; border-radius: 8px; background-color: var(--surface-subtle); }
.fill-summary.is-hanprint .summary-metrics { background-color: var(--accent-soft); }
.summary-metrics > div { display: flex; flex: 1; flex-direction: column; justify-content: center; gap: 6px; padding: 12px; }
.summary-metrics > div + div { border-left: 1px solid var(--line); }
.summary-metrics span { font-size: 12px; color: var(--text-muted); }
.summary-metrics strong { color: var(--brand-text); font-size: 25px; font-weight: 650; font-variant-numeric: tabular-nums; }
.fill-summary.is-hanprint .summary-metrics > div:first-child strong { color: var(--accent-strong); }
.summary-metrics small { font-size: 13px; font-weight: 550; }
.summary-section { margin: 0 16px; padding: 12px 0 16px; }
.summary-section + .summary-section { border-top: 1px solid var(--line); }
.summary-section h3 { margin: 0 0 12px; font-size: 12px; font-weight: 600; }
.sumline { margin-bottom: 12px; }
.sumline:last-child { margin-bottom: 0; }
.sum-name, .hpline { font-size: 12px; line-height: 1.7; overflow-wrap: anywhere; }
.sum-meta { display: flex; flex-wrap: wrap; gap: 4px 8px; color: var(--text-muted); font-size: 11px; margin-top: 4px; }
.update-hint { color: var(--el-color-warning); font-size: 11px; line-height: 1.5; }
.hpline { display: grid; gap: 3px; padding: 8px 0; }
.hp-item-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; font-size: 13px; font-weight: 550; }
.hp-item-heading strong { color: var(--accent-strong); flex-shrink: 0; font-variant-numeric: tabular-nums; }
.hp-item-project { color: var(--text-muted); font-size: 11px; }
.hp-track { display: flex; height: 4px; margin-top: 4px; overflow: hidden; border-radius: 4px; background: var(--surface-subtle); }
.hp-track > span { border-radius: inherit; background: var(--accent-strong); }
.summary-empty { margin: 4px 0 0; }
.submit-hint { margin: 12px 0 0; font-size: 12px; color: var(--el-color-warning); line-height: 1.6; }
.fill-history { margin: 14px 0 16px; padding: 0 16px 12px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); box-shadow: 0 1px 3px rgba(16, 24, 40, .03); }
.history-tabs :deep(.el-tabs__header) { margin-bottom: 4px; }
.history-tabs :deep(.el-tabs__item) { height: 40px; font-size: 13px; }
.history-tabs :deep(.el-tabs__nav-wrap::after) { height: 1px; background: var(--line); }
.history-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 32px; }
.history-head .el-button { height: 28px; padding: 4px 8px; }
.submit-log-scroll { max-height: 280px; overflow: auto; }
.submit-log { width: 100%; table-layout: fixed; border-spacing: 0; font-size: 12px; color: var(--ink-soft); }
.submit-log th, .submit-log td { height: 40px; padding: 0 16px; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; border-bottom: 1px solid var(--line); }
.submit-log th { position: sticky; top: 0; z-index: 1; height: 36px; font-weight: 500; color: var(--text-muted); background: var(--surface-subtle); }
.submit-log tbody tr:hover { background: var(--surface-subtle); }
.submit-log .log-count { width: 96px; }
.submit-log .log-action { width: 64px; text-align: center; }
.log-action button { display: inline-grid; place-items: center; vertical-align: middle; width: 30px; height: 28px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: inherit; cursor: pointer; }
.log-action button:hover:not(:disabled), .log-action button[aria-expanded="true"] { background: var(--accent-soft); color: var(--accent-strong); }
.log-action button:disabled { cursor: not-allowed; opacity: .6; }
.log-action svg { width: 14px; height: 14px; }
.submit-log-menu { position: absolute; }
.submit-log-scroll .history-empty { text-align: center; }
.fill-log-table { font-size: 12px; }
.fill-log-table :deep(.el-table__cell) { height: 40px; padding: 4px 0; }
.fill-log-table :deep(.el-table__header .el-table__cell) { height: 36px; }
.fill-log-table :deep(.cell) { padding: 0 16px; }
.fill-log-table :deep(.el-table__body .el-button) { padding: 4px 8px; height: 28px; }
.fill-log-table :deep(.el-table__expanded-cell) { padding: 0; }
.record-work { padding: 12px 16px; }
.log-status { color: var(--text-muted); }
.log-status.is-error { color: var(--danger); }
.log-status.is-success { color: var(--el-color-success); }
.history-empty { padding: 20px 0; color: var(--text-muted); font-size: 12px; }
.fill-actions { flex-shrink: 0; display: flex; align-items: center; gap: 8px; min-height: 62px; margin: 0; padding: 0 24px; border-top: 1px solid var(--line); background: var(--surface); box-shadow: 0 -4px 14px rgba(16, 24, 40, .04); }
.fill-actions .el-button + .el-button { margin-left: 0; }
.action-hint { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; font-size: 12px; color: var(--text-muted); }
.action-hint.is-warning { color: var(--el-color-warning); }
.action-hint .el-icon { flex-shrink: 0; }
.bind-project-name { font-size: 14px; font-weight: 600; color: var(--brand-text); }
.bind-hint { margin: 12px 0 16px; }
.bind-selection { margin: 16px 0 0; color: var(--accent-strong); font-size: 12px; }
.bind-status { width: 100%; margin-top: 12px; }
.bind-tasks { margin-top: 16px; min-height: 120px; }
.bind-task { display: flex; align-items: center; gap: 12px; width: 100%; padding: 12px; margin-bottom: 4px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--brand-text); text-align: left; cursor: pointer; }
.bind-task:hover { background: var(--surface-subtle); }
.bind-task.is-selected { background: var(--accent-soft); }
.bind-task:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: -2px; }
.task-radio { width: 14px; height: 14px; border: 1px solid var(--line-strong); border-radius: 50%; flex-shrink: 0; }
.bind-task.is-selected .task-radio { border-color: var(--accent-strong); background: var(--accent-strong); box-shadow: inset 0 0 0 4px var(--accent-soft); }
.task-description { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.task-description strong { font-size: 13px; font-weight: 500; overflow-wrap: anywhere; }
.task-description > span { font-size: 11px; color: var(--text-muted); }
.task-meta { display: flex; align-items: center; gap: 6px; min-height: 16px; }
.task-status { display: inline-flex; align-items: center; color: var(--text-muted); }
.task-cell .task-status { margin-left: 6px; flex-shrink: 0; }
.task-status .el-icon { font-size: 13px; }
.task-status.is-doing { color: var(--el-color-primary); }
.task-status.is-done { color: var(--el-color-success); }
.task-status.is-pause { color: var(--el-color-warning); }
.task-status.is-cancel { color: var(--danger); }
.collect-hint { padding: 24px 0; color: var(--text-muted); text-align: center; font-size: 12px; line-height: 1.6; }
.preview-content { margin: 0; padding: 16px; white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--brand-mono, monospace); font-size: 12px; line-height: 1.7; color: var(--brand-text); max-height: 62vh; overflow: auto; background: var(--surface-subtle); border: 1px solid var(--line); border-radius: 6px; }
@media (max-width: 1280px) {
  .fill-scroll { padding-left: 16px; padding-right: 16px; }
  .fill-actions { padding: 0 16px; }
  .fill-workspace { grid-template-columns: minmax(0, 1.16fr) minmax(240px, 0.84fr); gap: 12px; }
  .fill-toolbar { gap: 8px 16px; }
  .fill-range-tip { max-width: 320px; }
  .fill-group { gap: 8px; }
  .fill-log-table :deep(.cell) { padding: 0 12px; }
}
@media (max-width: 980px) {
  .fill-workspace { grid-template-columns: minmax(0, 1fr); }
  .action-hint { font-size: 11px; }
}
</style>

<style>
/* 上班时间下拉浮层挂在 body 上，需全局样式：最常选的前三个各用一种底色，悬停时加深一档 */
.fill-time-popper .el-select-dropdown__item.is-time-1 { background: #fbf0d3; }
.fill-time-popper .el-select-dropdown__item.is-time-2 { background: #e9eef6; }
.fill-time-popper .el-select-dropdown__item.is-time-3 { background: #f8e7da; }
.fill-time-popper .el-select-dropdown__item.is-time-1.is-hovering { background: #f7e6bd; }
.fill-time-popper .el-select-dropdown__item.is-time-2.is-hovering { background: #dfe7f2; }
.fill-time-popper .el-select-dropdown__item.is-time-3.is-hovering { background: #f3dccb; }
:root[data-theme='dark'] .fill-time-popper .el-select-dropdown__item.is-time-1 { background: #3b341c; }
:root[data-theme='dark'] .fill-time-popper .el-select-dropdown__item.is-time-2 { background: #242c38; }
:root[data-theme='dark'] .fill-time-popper .el-select-dropdown__item.is-time-3 { background: #3a2a20; }
:root[data-theme='dark'] .fill-time-popper .el-select-dropdown__item.is-time-1.is-hovering { background: #48401f; }
:root[data-theme='dark'] .fill-time-popper .el-select-dropdown__item.is-time-2.is-hovering { background: #2c3645; }
:root[data-theme='dark'] .fill-time-popper .el-select-dropdown__item.is-time-3.is-hovering { background: #483325; }
/* 旧工时清理确认：弹窗文案按行展示任务清单 */
.fill-cleanup-confirm .el-message-box__message { white-space: pre-line; }
</style>
