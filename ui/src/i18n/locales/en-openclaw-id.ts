import type { TranslationMap } from "../lib/types.ts";
import { en } from "./en.ts";

const enOpenClawId = {
  openclawId: {
    errorApprovalSignIn: "Sign in with NightClaw ID to approve another browser.",
    errorApprovalBrowser:
      "This browser cannot approve another browser. Use a different approved owner browser or your recovery kit.",
    errorApprovalTab:
      "Another tab is handling access requests. Use that tab, or close it and try again here.",
    errorApprovalExpired:
      "This access request expired or was canceled. Start a new request on the device that asked for access.",
    errorApprovalWait:
      "Wait for the verification number on both screens. Approve only if the numbers match.",
    technicalDetails: "Technical details",
    errorRegistrationUnsettled:
      "This claw's registration with NightClaw ID isn't finished. Publish it first, then move to new keys.",
    errorNotPrepared:
      "NightClaw hasn’t prepared this Claw for remote access. Close this dialog and start setup again.",
    errorAlreadyLinked:
      "This Claw is already linked to NightClaw ID. Close this dialog and check remote access in the account menu.",
    errorBindingUnpublished:
      "NightClaw ID doesn't have this claw's new keys yet. Publish them from the account menu, then unlink.",
    errorClawChanged: "NightClaw stopped this action because the Claw’s remote-access link changed.",
    errorUnlinkClawChanged:
      "NightClaw stopped the unlink because the Claw’s remote-access link changed. Select Cancel, then reopen Unlink from NightClaw ID to review the current link.",
    errorNotLinked: "NightClaw couldn’t find a remote-access link for this Claw.",
    errorIssuerUnavailable: "Could not reach NightClaw ID. Try again shortly.",
    errorIssuerInvalid:
      "NightClaw couldn’t verify the sign-in information from NightClaw ID. Ask the person who manages this Claw to check its setup.",
    errorAccountInvalid: "NightClaw couldn’t verify your NightClaw ID account. Start sign-in again.",
    errorSignInExpired: "This sign-in expired or was already used. Start sign-in again.",
    errorSignedOut:
      "NightClaw can’t use your NightClaw ID sign-in. In the account menu, sign out if that option is available, then sign in again.",
    errorTokenExchange: "Could not finish signing in. Start again.",
    errorVerification:
      "This change stopped because the claw or access request could not be verified. Review its details before trying again.",
    errorAddressMismatch:
      "NightClaw ID returned an address that doesn’t match this Claw’s setup. Ask the person who manages this Claw to check it.",
    errorRegistrationMismatch:
      "NightClaw couldn’t match this Claw to its registration in NightClaw ID. Ask the person who manages this Claw to check its setup.",
    errorNotOwner: "Use a browser that’s approved to manage access to this Claw.",
    errorCapsEscalation:
      "This browser can't give another device more owner permissions than it has. Use your recovery kit to grant them.",
    errorLimitReached:
      "This claw has reached its limit for owner devices or people. Remove one to add another.",
    errorExpired:
      "This access approval expired. Use an approved owner browser or your recovery kit.",
    errorNotYetValid:
      "NightClaw found a timestamp that appears to be in the future. Check that the date and time are correct before trying again.",
    errorConcurrentChange:
      "Access changed before NightClaw could finish this update. Review the device list before trying again.",
    errorNotPending: "This request is no longer waiting for approval. Refresh to see its status.",
    errorNameTaken: "This claw name is taken. Choose another name.",
    errorRemoteNotReady: "Remote access is not ready yet. Try again shortly.",
    errorConflict:
      "The saved setup or access details conflict with this request. Refresh and review them before trying again.",
    errorRequest: "The request could not be accepted. Check the details you entered and try again.",
    errorSignInLocal:
      "Sign-in can’t finish from this address. Open the Control UI at localhost on the computer running NightClaw and sign in there.",
    errorLinkCodeUnavailable: "Could not get a link code. Try again shortly.",
    errorUnavailable: "Could not finish remote access setup. Try again shortly.",
    error_setup:
      "Could not confirm that setup finished. Check remote access in the account menu before trying again.",
    error_signIn: "Sign-in with NightClaw ID didn’t finish. You can start sign-in again.",
    error_linkCode:
      "Could not prepare setup automatically. Get a link code from Add a claw and paste it below.",
    error_devices:
      "NightClaw couldn’t load your signed-in devices. Close and reopen Signed-in devices to try again.",
    error_remove:
      "NightClaw couldn’t confirm that access was removed. Check whether the device still appears in Signed-in devices before trying again.",
    error_approval:
      "Could not confirm the approval. Check Signed-in devices. If the new browser has access, remove its access before starting a new request.",
    error_saveKit:
      "NightClaw couldn’t save the recovery kit this way. Choose one of the other options.",
    error_signOut: "Could not sign out of NightClaw ID. Reload this page and try again.",
    error_open: "Could not open this. Try again.",
    menuTitle: "NightClaw ID",
    approveNewDevice: "Approve a new device",
    approvalNotice: "A new device is asking for owner access",
    approvalMemberClaim: "This request says it’s from {member}.",
    browserRequestClaim: "Browser request from {name}",
    browserRequestUnverified: "Unverified request",
    browserRequestContext: "{browser} · {time} left",
    browserRequestMember: "a member",
    browserRequestLocation: "Location reported by NightClaw ID: {location}",
    memberDeviceAddedNotice: "A member added a device",
    memberDeviceAddedNoticeBody:
      "It has the member’s existing role. Review or remove member devices in Remote access.",
    memberKitUsedNotice: "{name} used their recovery kit",
    memberKitUsedNoticeBody: "{device} was added. Review it in Remote access.",
    kitUsedNotice: "Your recovery kit was used to add {device}",
    kitUsedNoticeUnknown: "Your recovery kit was used to add a device",
    kitUsedNoticeBody:
      "If this wasn’t you, remove it in Signed-in devices. Your recovery kit can still add devices: to stop it, relink this claw as a new claw on the computer that runs it.",
    signIn: "Sign in with NightClaw ID",
    signInLocalOnly:
      "Sign in through Tailscale or another personal sign-in, or on the computer that runs this claw.",
    errorSignInCancelled: "Sign-in was cancelled in NightClaw ID.",
    errorDeviceSignInUnsupported:
      "NightClaw ID doesn’t offer this kind of sign-in. On the computer running NightClaw, open the Control UI at its localhost address and sign in there.",
    signInUnconfigured:
      "NightClaw ID is not set up for this claw. Ask the person who manages it to finish setup.",
    signedIn: "Signed in to NightClaw ID as {account}",
    signOut: "Sign out of NightClaw ID",
    signOutReachability: "This claw stays reachable for you and the people you've invited.",
    localOperator: "Local access",
    thisComputer: "This computer",
    accountFallback: "NightClaw ID account",
    ownerRole: "Owner",
    memberRoleOnClaw: "{role} on {claw}",
    thisClaw: "this claw",
    encryptedConnection: "End-to-end encrypted",
    thisDevice: "{label} · this device",
    unnamedDevice: "Approved browser",
    invitedBy: "Invited by {owner}",
    remoteAccessOn: "Remote access on",
    online: "Online",
    offline: "Offline",
    copyRemoteLink: "Copy claw link",
    remoteLinkCopied: "Claw link copied",
    remoteLinkCopyFailed:
      "NightClaw couldn’t copy the Claw link. Try copying it again from the account menu.",
    yourDevices: "Signed-in devices",
    reachOffer: "Signed in as {account}. Reach this claw from anywhere?",
    makeReachableLocalOnly:
      "To turn on remote access, sign in as an admin through Tailscale or another personal sign-in, or open NightClaw on the computer that runs this claw.",
    makeReachableAdminOnly: "Only an admin can turn on remote access for this claw.",
    needsLoaderDomain:
      "Remote access is not set up for this claw. Ask the person who manages it to finish setup.",
    makeReachable: "Turn on remote access",
    roleOperator: "Operator",
    roleViewer: "Viewer",
    moveToNewKeys: "Move to new keys",
    unlinkFromOpenClawId: "Unlink from NightClaw ID",
    keyRecoverySignIn: "Sign in with NightClaw ID from the account menu, then move to new keys.",
    keysMissing: "Remote access is off: a key file is missing",
    keysMismatch: "Remote access is off: a key file has the wrong key",
    keysRefusedDetail:
      "If you have the original key files, restore them on the computer running NightClaw and restart the Gateway. Or use your recovery kit to move to new keys on that computer.",
    bindingSuperseded: "Newer keys are in use for this claw",
    bindingSupersededDetail:
      "Moving the Claw or restoring a backup can leave its keys out of sync with NightClaw ID. If you didn’t move the keys, use your recovery kit to move to new keys on the computer running the Claw.",
    needsLinkCode: "New keys aren't published yet",
    needsLinkCodeDetail: "Publish them so your devices can reach this claw.",
    publishNewKeys: "Publish new keys",
    newKeysPublished: "New keys published",
    memberAskedToJoin: "{name} asked to join",
    nodeAskedToJoin: "{name} asked to join as a node",
    joinRequestDetail: "Review this request in Remote access.",
    joinRequestTimeLeft: "{time} left to decide",
    joinRequestMore: "{count} more waiting",
    joinRequestLater: "Later",
    joinRequestReview: "Review",
    memberUsedRecoveryKit: "{name} used a recovery kit",
    memberRecoveryUseDetail: "{browser} was added. Review access in Access → People.",
  },
} satisfies TranslationMap;

export const registerOpenClawIdEnglish = Object.assign(
  () => Object.assign(en.openclawId, enOpenClawId.openclawId),
  { catalog: enOpenClawId },
);
