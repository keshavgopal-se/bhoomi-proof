import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { runSync } from './sync';

export const SYNC_TASK = 'bhoomiproof-outbox-sync';

// Must be defined at module scope so Android WorkManager can wake the JS runtime.
TaskManager.defineTask(SYNC_TASK, async () => {
  try {
    await runSync({ reason: 'background' }); // honours the Wi-Fi-only setting
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

export async function registerBackgroundSync() {
  const status = await BackgroundTask.getStatusAsync();
  if (status !== BackgroundTask.BackgroundTaskStatus.Available) return false;
  if (!(await TaskManager.isTaskRegisteredAsync(SYNC_TASK))) {
    await BackgroundTask.registerTaskAsync(SYNC_TASK, { minimumInterval: 15 });
  }
  return true;
}
