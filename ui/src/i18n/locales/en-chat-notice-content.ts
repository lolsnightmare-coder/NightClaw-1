import type { TranslationMap } from "../lib/types.ts";
import { en } from "./en.ts";

const catalog = {
  chat: {
    systemNotice: {
      modelSignIn: "NightClaw couldn’t sign in. Check your account in Models.",
      managedRules:
        "NightClaw couldn’t apply one of your organization’s rules. Ask your admin to review it.",
      updateFailed: "NightClaw couldn’t finish the update",
      restartFailed: "NightClaw couldn’t restart",
      restartRequired: "Restart NightClaw to apply the changes.",
      automationSkipped: "An automation didn’t run",
      automation: "This automation",
      automationName: "“{name}”",
      paused: "{name} is paused",
      fixSchedule: "Check the schedule in Automations and fix any errors before you resume it.",
      restoreChat: "Restore the chat that started this automation or recreate it in another chat.",
      deliveryFailed: "{name} finished, but delivery failed",
      notStarted: "{name} couldn’t start",
      continueTask: "Send a message to continue.",
      automationFailed: "An automation failed",
      automationIncomplete: "{name} couldn’t finish all its checks",
      incomplete: "Results may be incomplete. Review the missing items in Automations.",
      reviewAutomation: "Open Automations to review the run.",
      checkDelivery:
        "NightClaw couldn’t confirm delivery. Check for the message before running the automation again.",
      alreadyDelivered: "This run sent a message. Check it before running the automation again.",
      noDelivery: "The scheduled message didn’t arrive. Check the destination in Automations.",
      snooze: "NightClaw couldn’t snooze this session",
      snoozeAgain: "Ask NightClaw to try again.",
      checkSnooze:
        "NightClaw couldn’t confirm the snooze. Check whether this session is snoozed before asking for a new time.",
      checkArchive:
        "NightClaw couldn’t confirm the archive. Check whether this session is archived before trying again.",
      files: "Some files were too large to save",
      download:
        "NightClaw saved your other changes. To keep these files, open Files, select each one, and choose Download.",
      commits:
        "NightClaw saved the file changes without the Git commits. Review the changes before committing them.",
      images: "NightClaw couldn’t load one or more images",
      resendImages: "Send the missing images again.",
      helperResult: "A helper’s result couldn’t reach this chat",
      openHelper: "Open the helper’s chat in Codex to see the result.",
      askHelper: "Send a message to get the saved update.",
      backgroundResult: "NightClaw couldn’t deliver a background task’s result",
      restoreAccess:
        "The person who started the task lost access. Ask an admin to restore it, then start the task again.",
      requestAgain:
        "NightClaw couldn’t verify the original sign-in. Send a new message to start the task again.",
      modelReverted:
        "The selected model didn’t work. NightClaw switched back to the previous model.",
      accessChanged:
        "This model doesn’t support the previous access level. NightClaw switched to {level}.",
      recent:
        "Only recent messages were available for this reply. Your history is saved. Resend any earlier details you need.",
      busy: "Some connected tools are busy. Try your request again in a moment.",
      tools: "Some connected tools couldn’t restart",
      askAdmin: "Ask whoever manages NightClaw for help, then try again.",
      workspace: "NightClaw couldn’t start work on your files",
      readFiles: "NightClaw couldn’t read your files",
      rules: "NightClaw couldn’t apply your custom rules. Review them before continuing.",
      hookFailed: "“{name}” couldn’t complete the request",
      checkService: "Check the service and try again.",
      delayed: "Your message is still queued. NightClaw hasn’t confirmed delivery yet.",
      remote: "The command didn’t finish successfully on your device",
      checkDevice: "Check the device before trying again.",
      helper: "Helper",
      started: "Helper started",
      helperUpdate: "Helper update",
      helperStarting: "The helper is taking longer than usual to start.",
      helperWaiting: "Still waiting for the helper to respond.",
      updatesStopped:
        "Progress updates stopped. The task may still be running. Ask for its status before starting it again.",
      helperFailed: "A helper couldn’t finish its task",
      taskFailed: "A background task failed",
      taskRetry: "Ask NightClaw to check the task and try again.",
      taskInput: "A background task needs your input. Send a message to continue.",
    },
  },
} satisfies TranslationMap;

export const registerChatNoticeContentEnglish = Object.assign(
  () => {
    Object.assign(en.chat.systemNotice, catalog.chat.systemNotice);
  },
  { catalog },
);
