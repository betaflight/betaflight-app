<!--
This file is part of Betaflight.

Betaflight is free software. You can redistribute this software
and/or modify this software under the terms of the GNU General
Public License as published by the Free Software Foundation,
either version 3 of the License, or (at your option) any later
version.

Betaflight is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.

See the GNU General Public License for more details.

You should have received a copy of the GNU General Public
License along with this software.

If not, see <http://www.gnu.org/licenses/>.
-->
<template>
    <BaseTab tab-name="cloud_logs">
        <div class="content_wrapper grid-box col1">
            <div class="tab_title">{{ $t("tabCloudLogs") }}</div>
            <TabLoadingState v-if="loading && logs.length === 0">
                <span class="ml-2 text-dimmed">{{ $t("dataWaitingForData") }}</span>
            </TabLoadingState>

            <template v-else>
                <UiBox v-if="message" type="neutral" collapsible>
                    <p>{{ message }}</p>
                </UiBox>

                <UiBox :title="$t('tabCloudLogs')" type="neutral" collapsible class="min-w-0">
                    <p v-if="loadFailed && logs.length === 0" class="text-sm py-4">{{ $t("cloudLogLoadFailed") }}</p>
                    <template v-else>
                        <p class="text-sm text-dimmed mb-3">
                            {{ $t("cloudLogStorageUsed", { used: formatSize(used) }) }}
                        </p>
                        <div v-if="logs.length === 0" class="text-dimmed text-sm py-4">
                            {{ $t("cloudLogNoLogs") }}
                        </div>
                    </template>

                    <template v-for="(craftLogs, craft) in groupedLogs" :key="craft">
                        <div class="mb-4">
                            <div class="text-sm font-bold text-[var(--color-primary-500)] mb-1">{{ craft }}</div>
                            <div class="hidden xl:block">
                                <UTable :data="craftLogs" :columns="columns" class="text-sm">
                                    <template #logStart-cell="{ row }">
                                        {{ formatLogDate(row.original) }}
                                    </template>
                                    <template #name-cell="{ row }">
                                        <span class="block w-[200px] truncate" :title="describe(row.original)">
                                            {{ row.original.name }}
                                        </span>
                                    </template>
                                    <template #firmware-cell="{ row }">
                                        <span class="block w-[180px] truncate" :title="row.original.firmware || ''">
                                            {{ row.original.firmware || "" }}
                                        </span>
                                        <span class="block w-[180px] truncate text-dimmed text-xs">
                                            {{ row.original.board || "" }}
                                        </span>
                                    </template>
                                    <template #size-cell="{ row }">
                                        {{ formatSize(row.original.size) }}
                                    </template>
                                    <template #actions-cell="{ row }">
                                        <div class="flex gap-1 whitespace-nowrap">
                                            <UTooltip :text="$t('actionDownload')">
                                                <UButton
                                                    size="xs"
                                                    variant="soft"
                                                    icon="i-lucide-download"
                                                    :aria-label="$t('actionDownload')"
                                                    loading-auto
                                                    @click="download(row.original)"
                                                />
                                            </UTooltip>
                                            <UTooltip :text="$t('actionEdit')">
                                                <UButton
                                                    size="xs"
                                                    variant="soft"
                                                    icon="i-lucide-pencil"
                                                    :aria-label="$t('actionEdit')"
                                                    @click="startEdit(row.original)"
                                                />
                                            </UTooltip>
                                            <UTooltip :text="$t('actionDelete')">
                                                <UButton
                                                    size="xs"
                                                    variant="soft"
                                                    color="error"
                                                    icon="i-lucide-trash-2"
                                                    :aria-label="$t('actionDelete')"
                                                    @click="confirmRemove(row.original)"
                                                />
                                            </UTooltip>
                                        </div>
                                    </template>
                                </UTable>
                            </div>

                            <div class="flex flex-col gap-2 xl:hidden">
                                <div
                                    v-for="log in craftLogs"
                                    :key="log.id"
                                    class="border border-default rounded-lg p-3 flex flex-col gap-2"
                                >
                                    <div class="flex items-baseline justify-between gap-2">
                                        <span class="min-w-0 flex-1 font-semibold break-words">{{ log.name }}</span>
                                        <span class="text-dimmed text-xs whitespace-nowrap">{{
                                            formatLogDate(log)
                                        }}</span>
                                    </div>
                                    <p v-if="log.description" class="text-dimmed text-sm break-words">
                                        {{ log.description }}
                                    </p>
                                    <p class="text-dimmed text-xs break-words">
                                        {{ [log.firmware, log.board].filter(Boolean).join(" · ") }}
                                    </p>
                                    <p class="text-dimmed text-xs">
                                        {{
                                            $t("cloudLogSessionsAndSize", {
                                                sessions: log.sessions,
                                                size: formatSize(log.size),
                                            })
                                        }}
                                    </p>
                                    <div class="flex flex-wrap gap-2">
                                        <UButton
                                            size="xs"
                                            variant="soft"
                                            icon="i-lucide-download"
                                            loading-auto
                                            @click="download(log)"
                                        >
                                            {{ $t("actionDownload") }}
                                        </UButton>
                                        <UButton
                                            size="xs"
                                            variant="soft"
                                            icon="i-lucide-pencil"
                                            @click="startEdit(log)"
                                        >
                                            {{ $t("actionEdit") }}
                                        </UButton>
                                        <UButton
                                            size="xs"
                                            variant="soft"
                                            color="error"
                                            icon="i-lucide-trash-2"
                                            @click="confirmRemove(log)"
                                        >
                                            {{ $t("actionDelete") }}
                                        </UButton>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </template>
                </UiBox>
            </template>

            <Dialog v-model="isEditing" :title="$t('cloudLogEditTitle')">
                <div class="flex flex-col gap-3">
                    <div>
                        <label for="cloud-log-edit-name" class="text-sm font-semibold block mb-1">{{
                            $t("labelName")
                        }}</label>
                        <UInput id="cloud-log-edit-name" v-model="editName" size="xs" class="w-full" :maxlength="256" />
                    </div>
                    <div>
                        <label for="cloud-log-edit-description" class="text-sm font-semibold block mb-1">{{
                            $t("labelDescription")
                        }}</label>
                        <UTextarea
                            id="cloud-log-edit-description"
                            v-model="editDescription"
                            size="xs"
                            class="w-full"
                            :rows="4"
                            :maxlength="256"
                        />
                    </div>
                </div>
                <template #footer>
                    <UButton size="xs" loading-auto @click="saveEdit">
                        {{ $t("actionSave") }}
                    </UButton>
                </template>
            </Dialog>

            <UModal :open="uploading" :close="false" :dismissible="false" :ui="{ content: 'w-[360px]' }">
                <template #body>
                    <div class="text-lg mb-2">{{ $t("cloudLogUploading") }}</div>
                    <UProgress :model-value="progress" :max="100" class="mt-3" />
                    <div class="flex justify-end mt-3">
                        <UButton variant="outline" :label="$t('cancel')" @click="cancelUpload" />
                    </div>
                </template>
            </UModal>
        </div>

        <div class="content_toolbar toolbar_fixed_bottom">
            <UButton icon="i-lucide-upload" :loading="uploading" @click="uploadFromFile">
                {{ $t("cloudLogUploadFile") }}
            </UButton>
        </div>
    </BaseTab>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useTranslation } from "i18next-vue";
import BaseTab from "./BaseTab.vue";
import UiBox from "../elements/UiBox.vue";
import Dialog from "../elements/Dialog.vue";
import TabLoadingState from "../elements/TabLoadingState.vue";
import loginManager from "@/js/LoginManager";
import { bytesToSize } from "@/js/utils/common";
import { useCloudLogList, useCloudLogUpload } from "@/composables/useCloudLogs";
import { useDialog } from "@/composables/useDialog";
import type { CloudLog } from "@/js/UserApi";

const { t } = useTranslation();
const { loading, loadFailed, logs, used, message, load, download, update, remove, pickLogFile } = useCloudLogList();
const { uploading, progress, upload, cancel: cancelUpload } = useCloudLogUpload();
const dialog = useDialog();

const isEditing = ref(false);
const editing = ref<CloudLog | null>(null);
const editName = ref("");
const editDescription = ref("");
let editSession = 0;
let unmounted = false;

let unsubscribeLogin: ReturnType<typeof loginManager.onLogin> | null = null;
let unsubscribeLogout: ReturnType<typeof loginManager.onLogout> | null = null;

const columns = computed(() => [
    { accessorKey: "logStart", header: t("labelDate") },
    { accessorKey: "name", header: t("labelName") },
    { accessorKey: "firmware", header: t("cloudLogFirmware") },
    { accessorKey: "sessions", header: t("cloudLogSessions") },
    { accessorKey: "size", header: t("cloudLogSize") },
    { id: "actions", header: t("labelActions") },
]);

const groupedLogs = computed(() => {
    const grouped: Record<string, CloudLog[]> = Object.create(null);
    for (const log of logs.value) {
        const craft = log.craft || t("cloudLogNoCraftName");
        grouped[craft] ??= [];
        grouped[craft].push(log);
    }
    return grouped;
});

function formatSize(bytes: number) {
    return bytesToSize(bytes);
}

/** The log's own start time when the FC had a clock, otherwise when it was uploaded. Without a clock the FC writes year 0. */
function formatLogDate(log: CloudLog) {
    const start = log.logStart ? new Date(log.logStart) : null;
    const hadClock = start !== null && !Number.isNaN(start.getTime()) && start.getUTCFullYear() > 2000;
    return (hadClock ? start : new Date(log.created)).toLocaleString();
}

function describe(log: CloudLog) {
    return [log.name, log.description].filter(Boolean).join("\n");
}

function startEdit(log: CloudLog) {
    editSession++;
    editing.value = log;
    editName.value = log.name;
    editDescription.value = log.description ?? "";
    isEditing.value = true;
}

async function saveEdit() {
    const session = editSession;
    if (
        editing.value &&
        (await update(editing.value, editName.value, editDescription.value)) &&
        session === editSession
    ) {
        isEditing.value = false;
    }
}

async function confirmRemove(log: CloudLog) {
    const confirmed = await dialog.showYesNo(t("actionDelete"), t("cloudLogDeleteConfirm", { name: log.name }), {
        yesText: t("actionDelete"),
        noText: t("cancel"),
        destructive: true,
    });
    if (confirmed) {
        await remove(log);
    }
}

async function uploadFromFile() {
    const picked = await pickLogFile();
    if (picked && !unmounted && (await upload(picked.blob, picked.name))) {
        await load();
    }
}

onMounted(() => {
    unsubscribeLogin = loginManager.onLogin(() => load());
    unsubscribeLogout = loginManager.onLogout(() => load());
    void load();
});

onUnmounted(() => {
    unmounted = true;
    cancelUpload();
    unsubscribeLogin?.();
    unsubscribeLogout?.();
});
</script>
