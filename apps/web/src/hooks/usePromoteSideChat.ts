import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { sideChatPromotionBlocker } from "@t3tools/contracts/orchestrationV2";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell, useServerConfigs } from "../state/entities";
import { randomUUID } from "../lib/utils";
import { useEnvironmentScope } from "../state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { waitForAtomValue } from "../state/waitForAtomValue";

export function readPromotionBlocker(ref: ScopedThreadRef) {
  const projection = appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(ref))?.projection;
  const shell = readThreadShell(ref);
  if (!projection || !shell || shell.archivedAt !== null || shell.deletedAt !== null)
    return "unavailable";
  return sideChatPromotionBlocker(projection, ref.threadId, shell.latestUserMessageAt !== null);
}

export function usePromoteSideChat(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const configs = useServerConfigs();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const supported =
    environmentId !== null &&
    configs.get(environmentId)?.environment.capabilities.sideChatPromotion === true &&
    canOperate;
  const dispatch = useAtomCommand(threadEnvironment.promoteSideChat, { reportFailure: false });
  const promote = async (ref: ScopedThreadRef) => {
    if (!supported || readPromotionBlocker(ref) !== null) return false;
    const result = await dispatch({
      environmentId: ref.environmentId,
      input: {
        type: "thread.side-chat.promote",
        commandId: CommandId.make(randomUUID()),
        threadId: ref.threadId,
      },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not promote the side chat`,
          ...(error instanceof Error ? { description: error.message } : {}),
        });
      }
      return false;
    }
    const synced = await waitForAtomValue({
      registry: appAtomRegistry,
      atom: environmentThreadShells.threadShellAtom(ref),
      predicate: (shell) => shell !== null && shell.lineage.sideChat !== true,
      timeoutMs: 5000,
    });
    if (!synced)
      toastManager.add({
        type: "error",
        title: gt`Still waiting for the promoted thread to sync.`,
      });
    return synced;
  };
  return { supported, promote };
}
