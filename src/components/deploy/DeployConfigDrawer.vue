<template>
  <el-drawer
    :model-value="modelValue"
    :title="`部署设置 · ${form.name || '当前项目'}`"
    size="600px"
    class="deploy-config-drawer"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-alert v-if="busy" title="部署任务进行中，完成后可修改设置" type="info" :closable="false" />
    <div class="deploy-config-scroll" :inert="busy">
      <el-alert v-if="form.configMode !== 'quick'" title="数据库备份、健康检查和数据同步只作用于当前项目与环境，切换或编辑共享服务器不会套用其他项目的设置。" type="info" :closable="false" />
      <el-card shadow="never" class="card">
        <template #header>
          <div class="card-header">
            <span>基本信息</span>
            <el-button v-if="form.configMode !== 'quick'" text size="small" type="primary" @click="openCopyDialog"><el-icon><CopyDocument /></el-icon>从其他项目复制</el-button>
          </div>
        </template>
        <div class="f-row">
          <span class="f-label">配置方式</span>
          <el-radio-group v-model="form.configMode" size="small">
            <el-radio-button value="quick">极简配置</el-radio-button>
            <el-radio-button value="manual">完整配置</el-radio-button>
          </el-radio-group>
          <span class="f-mini">{{ form.configMode === 'quick' ? '发布时按本项目自动生成其余部署配置' : '全部部署参数手动维护' }}</span>
        </div>
        <div class="f-row">
          <span class="f-label">项目名称</span>
          <el-input v-model="form.name" placeholder="如 myapp" style="flex: 1" />
        </div>
        <div class="f-row">
          <span class="f-label">本地目录</span>
          <el-input v-model="form.localPath" placeholder="D:\projects\myapp" style="flex: 1" />
          <el-button @click="browseLocal"><el-icon><Folder /></el-icon></el-button>
        </div>
        <div v-if="form.targets.length > 1" class="f-row">
          <label class="f-label" for="deploy-default-target">默认环境</label>
          <el-select id="deploy-default-target" v-model="form.defaultTargetId" :empty-values="[null, undefined]" style="flex: 1">
            <el-option label="自动选择" value="" />
            <el-option v-for="t in form.targets" :key="t.id" :value="t.id" :label="t.name || '未命名环境'" />
          </el-select>
        </div>
        <template v-if="form.configMode === 'quick' && activeTarget">
          <!-- 多环境：先指明在改哪个环境，下面的服务器与项目地址都跟着它走 -->
          <div v-if="form.targets.length > 1" class="f-row">
            <span class="f-label">部署环境</span>
            <el-select :model-value="activeTargetId" style="flex: 1" @update:model-value="emit('update:activeTargetId', $event)">
              <el-option v-for="t in form.targets" :key="t.id" :value="t.id" :label="t.name || '未命名环境'" />
            </el-select>
          </div>
          <div class="f-row">
            <span class="f-label">部署服务器</span>
            <el-select :model-value="activeTarget?.serverId" placeholder="选择服务器" clearable style="flex: 1" @change="selectServer">
              <el-option v-for="server in servers" :key="server.id" :value="server.id" :label="`${server.name} · ${server.host}`" />
            </el-select>
          </div>
          <p v-if="activeTarget?.server?.host" class="f-mini">{{ activeTarget.server.username }}@{{ activeTarget.server.host }}:{{ activeTarget.server.port }}（登录信息统一在服务器管理维护）</p>
          <p v-else class="f-mini">请先添加或选择服务器</p>
          <div class="f-row">
            <span class="f-label">项目地址</span>
            <el-input v-model="activeTarget.remotePath" placeholder="/opt/apps/myapp（服务器上的部署目录）" style="flex: 1" />
          </div>
          <div class="f-row">
            <span class="f-label">数据同步</span>
            <el-switch v-model="activeTarget.dataSync.enabled" />
            <span class="f-mini">{{ activeTarget.dataSync.enabled ? '发布时把本地数据目录推送到服务器' : '不同步本地数据' }}</span>
          </div>
        </template>
        <template v-else>
        <div class="f-row">
          <span class="f-label">部署形态</span>
          <el-radio-group v-model="form.deployMode" size="small">
            <el-radio-button value="auto">自动发布</el-radio-button>
            <el-radio-button value="docker">Docker Compose</el-radio-button>
            <el-radio-button value="script">脚本部署</el-radio-button>
          </el-radio-group>
        </div>
        <el-alert v-if="form.deployMode === 'auto'" title="自动识别项目并在服务器构建，缺少部署文件时使用已配置 AI；无需配置打包命令和目录。" type="info" :closable="false" />
        <div v-if="form.deployMode === 'auto'" class="f-row">
          <span class="f-label">服务端口</span><el-input-number v-model="form.autoDeploy.port" :min="0" :max="65535" /><span class="f-mini">0 为该项目自动分配</span>
        </div>
        <div v-if="form.deployMode === 'docker'" class="f-row">
          <span class="f-label">Compose</span>
          <el-input v-model="form.composeFile" placeholder="docker-compose.yml（支持 compose.yaml 等常见命名自动回退）" style="flex: 1" />
        </div>
        <div v-if="form.deployMode === 'docker'" class="f-row check-row">
          <el-checkbox v-model="form.docker.requireReleaseEvidence">发布副本凭证校验（release-evidence.json）</el-checkbox>
        </div>
        <div v-if="form.deployMode === 'docker' && form.docker.requireReleaseEvidence" class="f-row">
          <span class="f-label">准备命令</span>
          <el-input v-model="form.docker.prepareCommand" placeholder="node scripts/prepare-release.cjs --version {version}（留空则发布前手动 prepare）" style="flex: 1; font-family: monospace" />
          <el-input-number v-model="form.docker.prepareTimeoutSec" :min="30" :max="3600" controls-position="right" style="width: 110px" />
          <span class="f-mini">秒超时</span>
        </div>
        <template v-else-if="form.deployMode === 'script'">
          <div class="f-row">
            <span class="f-label">产物目录</span>
            <el-input v-model="form.scriptMode.artifactDir" placeholder="release" style="width: 200px" />
            <span class="f-mini">相对项目根，存放 tar.gz / zip 发布包</span>
          </div>
          <div class="f-row">
            <span class="f-label">升级脚本</span>
            <el-input v-model="form.scriptMode.upgradeScript" placeholder="upgrade.sh" style="width: 200px" />
            <span class="f-mini">发布包顶层目录内的升级入口</span>
          </div>
          <div class="f-row">
            <span class="f-label">打包命令</span>
            <el-input v-model="form.scriptMode.packageCommand" placeholder="bash package.sh（留空不自动打包）" style="flex: 1; font-family: monospace" />
            <el-input-number v-model="form.scriptMode.packageTimeoutSec" :min="30" :max="3600" controls-position="right" style="width: 110px" />
            <span class="f-mini">秒超时</span>
          </div>
          <div class="f-row check-row">
            <el-checkbox v-model="form.scriptMode.autoBumpVersion">自动同步项目版本号（成功发布后写回源项目）</el-checkbox>
            <el-checkbox v-model="form.scriptMode.autoReleaseNotes">缺失发布说明时自动生成初稿</el-checkbox>
          </div>
                    <div class="f-row check-row">
            <el-checkbox v-model="form.scriptMode.bootstrapJava">缺 Java 17 时自动安装</el-checkbox>
            <el-checkbox v-model="form.scriptMode.bootstrapPgdump">缺 pg_dump 时自动安装</el-checkbox>
          </div>
                            </template>
        <div class="f-row">
          <span class="f-label">版本号</span>
          <el-radio-group v-model="form.version.strategy" size="small">
            <el-radio-button value="auto">自动识别</el-radio-button>
            <el-radio-button value="manual">手动指定</el-radio-button>
          </el-radio-group>
          <el-input
            v-if="form.version.strategy === 'manual'"
            v-model="form.version.manual"
            placeholder="如 1.2.3"
            style="width: 140px"
          />
          <el-tag v-else-if="detected.version" type="success" effect="plain" size="small">
            {{ detected.version }}（{{ detected.source }}）
          </el-tag>
          <el-tag v-else type="info" effect="plain" size="small">未识别到版本号</el-tag>
        </div>
              </template>
      </el-card>

      <!-- 部署目标（多环境）管理：极简配置不在这里增删环境；极简配置项目也可以有多个环境（如环境同步），
           当前环境在顶栏与上方「部署环境」切换 -->
      <el-card v-if="form.configMode !== 'quick'" shadow="never" class="card">
        <template #header>
          <div class="card-header">
            <span>部署目标（多环境）</span>
            <span class="target-ops">
              <el-button text size="small" type="primary" @click="addTarget"><el-icon><Plus /></el-icon>新增环境</el-button>
              <el-button text size="small" :disabled="!activeTarget" @click="renameTarget">重命名</el-button>
              <el-button text size="small" type="danger" :disabled="form.targets.length <= 1" @click="removeTarget">删除</el-button>
            </span>
          </div>
        </template>
        <div class="target-row">
          <el-select :model-value="activeTargetId" style="width: 220px" placeholder="选择部署目标" @update:model-value="emit('update:activeTargetId', $event)">
            <el-option v-for="t in form.targets" :key="t.id" :value="t.id" :label="t.name || '未命名环境'" />
          </el-select>
          <span v-if="activeTarget" class="target-host mono">
            {{ activeTarget.server.host || '未配置主机' }} → {{ activeTarget.remotePath || '未配置部署目录' }}
          </span>
        </div>
              </el-card>

      <el-card v-if="form.configMode !== 'quick'" shadow="never" class="card">
        <template #header>
          <div class="card-header"><span>服务器（当前目标）</span></div>
        </template>
        <template v-if="activeTarget">
          <div class="f-row">
            <span class="f-label">部署服务器</span>
            <el-select :model-value="activeTarget.serverId" placeholder="选择服务器" clearable style="flex: 1" @change="selectServer">
              <el-option v-for="server in servers" :key="server.id" :value="server.id" :label="`${server.name} · ${server.host}`" />
            </el-select>
          </div>
          <p class="f-mini selected-server" :data-host="activeTarget.server.host">{{ activeTarget.server.host ? `${activeTarget.server.username}@${activeTarget.server.host}:${activeTarget.server.port}（登录信息统一在服务器管理维护）` : '请先添加或选择服务器' }}</p>
          <p v-if="activeTarget.server.secretNeedsReentry || activeTarget.server.passphraseNeedsReentry" class="f-mini">旧版服务器凭据需在「服务器管理」中重新输入；项目配置仍已保留。</p>
          <div class="f-row">
            <span class="f-label">部署目录</span>
            <el-input v-model="activeTarget.remotePath" :readonly="form.deployMode === 'auto'" :placeholder="form.deployMode === 'auto' ? '发布时为此项目分配独立安装目录' : '/opt/apps/myapp'" style="flex: 1" />
          </div>
        </template>
              </el-card>

      <el-card v-if="form.configMode !== 'quick'" shadow="never" class="card">
        <template #header>
          <div class="card-header"><span>数据库备份 · {{ form.name }} / {{ activeTarget?.name }}</span></div>
        </template>
        <template v-if="activeTarget">
          <div v-if="form.deployMode === 'auto'" class="f-row">
            <el-select v-model="dbStrategy" style="width: 240px">
              <el-option value="auto" label="根据本项目自动识别" />
              <el-option value="manual" label="手动指定数据库" />
              <el-option value="off" label="本项目不备份数据库" />
            </el-select>
          </div>
          <p v-if="form.deployMode === 'auto' && dbStrategy === 'auto'" class="f-mini">根据本项目的 Compose 识别数据库，发布前备份正在运行的实例；首次安装没有旧数据库时跳过备份。</p>
          <p v-if="form.deployMode === 'auto' && dbStrategy === 'auto' && activeTarget.autoDb?.reason" class="f-mini">{{ activeTarget.autoDb.reason }}</p>
          <template v-if="form.deployMode !== 'auto' || dbStrategy === 'manual'">
          <div v-if="form.deployMode !== 'auto'" class="f-row check-row">
            <el-checkbox v-model="activeTarget.db.enabled">发布前备份数据库</el-checkbox>
          </div>
          <p class="f-mini">仅备份本项目指定的数据库；无数据库的项目可关闭。自动发布也会执行这里保存的备份设置。</p>
          <div class="f-row">
            <el-select v-model="activeTarget.db.type" style="width: 130px" :disabled="!activeTarget.db.enabled">
              <el-option value="postgres" label="PostgreSQL" />
              <el-option value="mysql" label="MySQL" />
            </el-select>
            <el-input v-model="activeTarget.db.container" placeholder="数据库容器名" style="width: 160px" :disabled="!activeTarget.db.enabled" />
            <el-input v-model="activeTarget.db.name" placeholder="库名" style="width: 140px" :disabled="!activeTarget.db.enabled" />
            <el-input v-model="activeTarget.db.user" placeholder="用户(可选)" style="width: 130px" :disabled="!activeTarget.db.enabled" />
          </div>
          </template>
          <div class="f-row">
            <span class="f-label">数据库备份保留</span>
            <el-input-number v-model="activeTarget.db.keepBackups" :min="1" :max="50" :step-strictly="true" placeholder="默认" controls-position="right" style="width: 90px" />
            <span class="f-mini">份，留空时使用默认设置</span>
          </div>
        </template>
              </el-card>

      <el-card v-if="form.configMode !== 'quick'" shadow="never" class="card">
        <template #header><div class="card-header"><span>部署选项</span></div></template>
        <div class="f-row check-row">
          <el-checkbox v-model="form.deploy.backupCode">发布前备份代码</el-checkbox>
          <el-checkbox v-model="form.deploy.autoRollback">失败自动回滚</el-checkbox>
          <el-checkbox v-model="form.deploy.deleteUploadAfterSuccess">成功后删除上传包</el-checkbox>
        </div>
        <div class="f-row">
          <el-checkbox v-model="form.deploy.archiveOutput">发布成功后归档并清空本机 output</el-checkbox>
          <span class="f-mini">发布记录移到 release-archive，其余 output 内容会删除</span>
        </div>
        <div class="f-row">
          <span class="f-label">保留数量</span>
          <span class="f-mini">最近</span>
          <el-input-number v-model="form.deploy.keepReleases" :min="1" :max="50" controls-position="right" style="width: 90px" />
          <span class="f-mini">个版本 /</span>
          <el-input-number v-model="form.deploy.keepBackups" :min="1" :max="50" controls-position="right" style="width: 90px" />
          <span class="f-mini">份备份</span>
        </div>
        <div v-if="form.deployMode !== 'script' && form.docker" class="f-row">
          <span class="f-label">构建超时</span>
          <el-input-number v-model="form.docker.buildTimeoutMin" :min="0" :max="720" controls-position="right" style="width: 90px" />
          <span class="f-mini">分钟，0 为不限；超时自动取消发布，运行中的版本不受影响</span>
        </div>
              </el-card>

      <el-card v-if="form.configMode !== 'quick'" shadow="never" class="card">
        <template #header>
          <div class="card-header"><span>健康检查 · {{ form.name }} / {{ activeTarget?.name }}</span></div>
        </template>
        <template v-if="activeTarget">
          <div v-if="form.deployMode === 'auto'" class="f-row">
            <el-radio-group v-model="activeTarget.health.strategy" size="small">
              <el-radio-button value="auto">依据本项目自动检查</el-radio-button>
              <el-radio-button value="manual">自定义 HTTP 检查</el-radio-button>
            </el-radio-group>
          </div>
          <p v-if="form.deployMode === 'auto' && activeTarget.health.strategy !== 'manual'" class="f-mini">优先使用本项目已有的容器健康检查；否则使用部署方案识别的业务接口。其他项目的检查地址不会复用到此处。</p>
          <template v-if="form.deployMode !== 'auto' || activeTarget.health.strategy === 'manual'">
          <div class="f-row check-row">
            <el-checkbox v-model="activeTarget.health.enabled">启用 HTTP 健康检查</el-checkbox>
          </div>
          <div class="f-row">
            <span class="f-label">检查地址</span>
            <el-input
              v-model="activeTarget.health.url"
              placeholder="http://127.0.0.1:8080/actuator/health"
              style="flex: 1"
              :disabled="!activeTarget.health.enabled"
            />
          </div>
          <div class="f-row">
            <span class="f-label">超时/间隔</span>
            <el-input-number v-model="activeTarget.health.timeout" :min="10" :max="600" controls-position="right" style="width: 100px" :disabled="!activeTarget.health.enabled" />
            <span class="f-mini">秒内，每</span>
            <el-input-number v-model="activeTarget.health.interval" :min="1" :max="30" controls-position="right" style="width: 90px" :disabled="!activeTarget.health.enabled" />
            <span class="f-mini">秒探测一次</span>
          </div>
          </template>
        </template>
              </el-card>

      <el-card v-if="form.configMode !== 'quick'" shadow="never" class="card">
        <template #header>
          <div class="card-header"><span>数据同步 · {{ form.name }} / {{ activeTarget?.name }}</span></div>
        </template>
        <template v-if="activeTarget">
          <div class="f-row check-row">
            <el-checkbox v-model="activeTarget.dataSync.enabled">发布时同步本地数据</el-checkbox>
          </div>
          <p class="f-mini">按本项目单独启用，来源以项目本地目录为基准，目标位于该项目安装目录内。导入命令和应用账号也只用于此项目。</p>
          <p class="f-mini">自动发布中，容器直接读取的数据会在启动前同步；应用导入命令在健康检查通过后执行。回滚代码不会撤回已同步的数据。</p>
          <div class="f-row">
            <span class="f-label">本地数据目录</span>
            <el-input
              v-model="activeTarget.dataSync.localDir"
              placeholder="data"
              style="width: 220px"
              :disabled="!activeTarget.dataSync.enabled"
            />
            <span class="f-mini">相对项目根</span>
          </div>
          <div class="f-row">
            <span class="f-label">服务器目标目录</span>
            <el-input
              v-model="activeTarget.dataSync.remoteDir"
              placeholder="shared/data"
              style="width: 220px"
              :disabled="!activeTarget.dataSync.enabled"
            />
            <span class="f-mini">相对部署目录</span>
          </div>
          <div class="f-row check-row" style="margin-top: 6px">
            <el-checkbox v-model="importEnabled" :disabled="!activeTarget.dataSync.enabled">同步后执行导入命令</el-checkbox>
          </div>
          <template v-if="importEnabled">
            <div class="f-row">
              <span class="f-label">导入命令</span>
              <el-input
                v-model="activeTarget.dataSync.importCommand"
                type="textarea"
                :rows="3"
                placeholder="bash {dataDir}/../deployer/import-products.sh {dataDir}"
                style="flex: 1; font-family: monospace"
              />
            </div>
            <div class="f-row">
              <span class="f-label">应用账号</span>
              <el-input v-model="activeTarget.dataSync.importUser" placeholder="应用登录用户名" style="width: 180px" />
              <!-- 直绑 dataSync.importSecret（与 SSH 密码同一模式）：留空＝保持已保存凭据，输入新值＝保存时替换。
                   不可用「闭包变量 + 可写 computed」做输入缓冲：getter 无响应式依赖，缓存永不失效，
                   el-input 每次输入后会把输入框同步回旧值，表现为无法输入且只落盘最后一个字符 -->
              <el-input
                v-model="activeTarget.dataSync.importSecret"
                type="password"
                show-password
                :placeholder="activeTarget.dataSync.importSecretNeedsReentry ? '旧版应用密码需重新输入' : activeTarget.dataSync.importSecretConfigured ? `${activeTarget.dataSync.importSecretMasked || '••••••'}（留空保持，输入新值替换）` : '应用登录密码'"
                style="width: 220px"
                @update:model-value="activeTarget.dataSync.clearImportSecret = false"
              />
            </div>
          </template>
        </template>
              </el-card>
      <el-card v-if="activeTarget" shadow="never" class="card">
        <template #header><div class="card-header"><span>OpenClaw 插件与技能</span><el-switch v-model="activeTarget.openclaw.enabled" /></div></template>
        <p class="f-mini">为当前环境配置。应用健康后同步到同一服务器的 OpenClaw 容器，校验并按需重启；失败恢复文件并按发布策略回滚应用。</p>
        <template v-if="activeTarget.openclaw.enabled">
          <div class="f-row"><span class="f-label">容器名称</span><el-input v-model="activeTarget.openclaw.container" placeholder="openclaw-wgl" style="flex: 1; min-width: 0" /></div>
          <div class="f-row"><span class="f-label">插件目录</span><el-input v-model="activeTarget.openclaw.pluginDir" placeholder="openclaw/plm-data-plugin（可留空）" style="flex: 1; min-width: 0" /></div>
          <div class="f-row"><span class="f-label">Skill 目录</span><el-input v-model="activeTarget.openclaw.skillDir" placeholder="openclaw/skills/openclaw-plm-data（可留空）" style="flex: 1; min-width: 0" /></div>
          <p class="f-mini">来源相对当前项目根目录，至少填写一项。插件目录需包含已构建的独立入口；Skill 目录需含 SKILL.md。沿用项目 .deployignore，自动更新插件技能与工作区技能两处副本。</p>
          <div class="f-row"><span class="f-label">配置根目录</span><el-input v-model="activeTarget.openclaw.home" placeholder="/root/.openclaw" style="flex: 1; min-width: 0" /></div>
          <div class="f-row"><span class="f-label">工作区目录</span><el-input v-model="activeTarget.openclaw.workspace" placeholder="/root/.openclaw/workspace" style="flex: 1; min-width: 0" /></div>
          <p class="f-mini">容器内目录。对应插件与技能须已在 OpenClaw 启用；同步不修改授权配置。此功能支持 Docker 和自动 Docker 发布。</p>
        </template>
      </el-card>
    </div>
    <template #footer>
      <div class="drawer-footer">
        <el-button @click="cancelEdit">取消</el-button>
        <el-button type="primary" :disabled="busy || !form.name" @click="emit('save')"><el-icon><Check /></el-icon>保存部署设置</el-button>
      </div>
    </template>

    <!-- 从其他项目复制部署配置 -->
    <el-dialog v-model="copyDialogVisible" title="从其他项目复制部署配置" width="480px" append-to-body>
      <el-alert type="warning" :closable="false" show-icon class="copy-alert">
        仅复制服务器选择，登录信息由服务器管理统一维护，部署目录、版本、数据库和构建参数由当前项目独立配置。
        现有环境保留。当前未保存的修改将丢弃。
      </el-alert>
      <div class="f-row">
        <span class="f-label">源项目</span>
        <el-select v-model="copyFromId" placeholder="选择要复制配置的项目" style="flex: 1">
          <el-option
            v-for="p in copyableProjects"
            :key="p.id"
            :value="p.id"
            :label="`${p.name}（${(p.targets || []).length} 个环境）`"
          />
        </el-select>
      </div>
      <template #footer>
        <el-button @click="copyDialogVisible = false">取消</el-button>
        <el-button type="primary" :disabled="!copyFromId" @click="confirmCopy">复制配置</el-button>
      </template>
    </el-dialog>
  </el-drawer>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { emptyTarget, refreshTargetServer } from './deploy-form'

const props = defineProps({
  /** 抽屉开关（v-model） */
  modelValue: { type: Boolean, default: false },
  /** 部署表单（响应式对象，字段由本组件直接编辑） */
  form: { type: Object, required: true },
  /** 当前编辑的部署目标 id（v-model:active-target-id） */
  activeTargetId: { type: String, default: '' },
  /** 自动识别的版本号 { version, source } */
  detected: { type: Object, default: () => ({ version: '', source: '' }) },
  /** 部署项目列表（复制配置时的源项目候选） */
  projects: { type: Array, default: () => [] },
  servers: { type: Array, default: () => [] },
  busy: { type: Boolean, default: false },
})
const emit = defineEmits(['update:modelValue', 'update:activeTargetId', 'save', 'reset-conn', 'copy-config'])

/** 当前编辑的部署目标（响应式：切换目标后服务器/健康检查卡随之切换） */
const activeTarget = computed(() => {
  const t = props.form.targets.find((x) => x.id === props.activeTargetId)
  return t || props.form.targets[0] || null
})

function selectServer(id) {
  const t = activeTarget.value
  if (!t) return
  t.serverId = id || ''
  t.server = { ...(props.servers.find((s) => s.id === id) || emptyTarget().server) }
  delete t.server.projects
  // 极简配置的部署目录由用户填写，不随服务器切换清空；自动发布模式才收回自动分配
  if (props.form.deployMode === 'auto' && props.form.configMode !== 'quick') { t.remotePath = ''; delete t.autoSudo; delete t.autoHealth; delete t.autoDb }
  emit('reset-conn')
}

const dbStrategy = computed({
  get: () => activeTarget.value?.db?.strategy || 'auto',
  set: (value) => {
    if (!activeTarget.value?.db) return
    activeTarget.value.db.strategy = value
    activeTarget.value.db.enabled = value === 'manual'
  },
})

// ─── 数据同步导入钩子：开关代理（写入 dataSync.importMode）───
const importEnabled = computed({
  get: () => activeTarget.value?.dataSync?.importMode === 'command',
  set: (v) => {
    if (activeTarget.value?.dataSync) activeTarget.value.dataSync.importMode = v ? 'command' : 'none'
  },
})

// ─── 取消回滚：抽屉直接编辑父级 form，取消必须恢复打开时的快照，否则修改残留（脏标记挂着、发布被禁用）───
let openSnapshot = null
watch(() => [props.modelValue, props.form.id], ([open]) => {
  if (open) openSnapshot = JSON.parse(JSON.stringify(props.form))
})
function cancelEdit() {
  if (openSnapshot) {
    // 整体替换数组与逐键覆盖标量：保持 form 引用不变（父级依赖同一响应式对象）
    const restored = JSON.parse(JSON.stringify(openSnapshot))
    Object.keys(props.form).forEach((key) => delete props.form[key])
    Object.assign(props.form, restored)
  }
  emit('update:modelValue', false)
}

/**
 * 重置取消快照为当前表单。父级在「已落盘」的操作（如从其他项目复制）之后调用：
 * 这些改动已写入磁盘、不可撤销，若用户随后点「取消」把界面回滚到改动前，
 * 就会出现「磁盘已变、界面没变」的假象（并且后续发布会用回滚后的旧配置）。
 */
function rebaseline() {
  openSnapshot = JSON.parse(JSON.stringify(props.form))
}
function refreshServerSnapshot(servers) {
  for (const target of openSnapshot?.targets || []) {
    const server = servers.find((s) => s.id === target.serverId)
    if (server) refreshTargetServer(target, server, openSnapshot.deployMode === 'auto')
  }
}
defineExpose({ rebaseline, refreshServerSnapshot })

// ─── 部署目标（多环境）管理 ───
async function addTarget() {
  const t = emptyTarget()
  // 取第一个未被占用的环境编号：length+1 在删除过中间环境后会与现存环境重名
  const used = new Set(props.form.targets.map((x) => x.name))
  let n = props.form.targets.length + 1
  while (used.has(`环境 ${n}`)) n += 1
  t.name = `环境 ${n}`
  props.form.targets.push(t)
  emit('update:activeTargetId', t.id)
  emit('reset-conn')
  ElMessage.success(`已添加「${t.name}」，填写服务器信息后记得保存配置`)
}

async function renameTarget() {
  const t = activeTarget.value
  if (!t) return
  try {
    const { value } = await ElMessageBox.prompt('环境名称（如：测试 / 生产）', '重命名目标', {
      inputValue: t.name, confirmButtonText: '确定', cancelButtonText: '取消',
      inputPattern: /\S+/, inputErrorMessage: '名称不能为空',
    })
    t.name = value.trim()
  } catch { /* 取消 */ }
}

async function removeTarget() {
  const t = activeTarget.value
  if (!t || props.form.targets.length <= 1) return
  try {
    await ElMessageBox.confirm(
      `确认删除目标「${t.name}」（${t.server.host || '未配置主机'}）？仅删除该环境的配置，不影响服务器。`,
      '删除目标', { type: 'warning' },
    )
  } catch { return }
  const i = props.form.targets.indexOf(t)
  props.form.targets.splice(i, 1)
  if (props.form.defaultTargetId === t.id) props.form.defaultTargetId = ''
  if (props.activeTargetId === t.id) emit('update:activeTargetId', props.form.targets[Math.max(0, i - 1)].id)
  ElMessage.success('已删除目标')
}

// ─── 从其他项目复制部署配置 ───
const copyDialogVisible = ref(false)
const copyFromId = ref('')

/** 源项目候选：排除当前项目自身 */
const copyableProjects = computed(() => props.projects.filter((p) => p.id !== props.form.id))

function openCopyDialog() {
  copyFromId.value = ''
  copyDialogVisible.value = true
}

function confirmCopy() {
  if (!copyFromId.value) return
  copyDialogVisible.value = false
  emit('copy-config', copyFromId.value)
}

async function browseLocal() {
  const dir = await window.gitReport.pickDirectory()
  if (dir) props.form.localPath = dir
}
</script>

<style scoped>
.f-row { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; flex-wrap: wrap; }
.f-row:last-child { margin-bottom: 0; }
.f-label { width: 76px; flex-shrink: 0; font-size: 13px; color: var(--brand-text); text-align: right; }
.f-mini { font-size: 12px; color: var(--brand-text-sub); }
.check-row { gap: 16px; }

.target-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.target-ops { display: inline-flex; align-items: center; gap: 2px; }
</style>
