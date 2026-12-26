import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";
import { serverEnvironment } from "../state/server";

const noSettings = Atom.make<ServerSettings | null>(null).pipe(
  Atom.withLabel("provider-icon-no-settings"),
);

export function providerIconSettingsAtom(environmentId: EnvironmentId | undefined) {
  return environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noSettings;
}

export function useProviderCustomIcon(
  environmentId: EnvironmentId | undefined,
  instanceId: ProviderInstanceId | null | undefined,
) {
  return useAtomValue(providerIconSettingsAtom(environmentId), (settings) =>
    instanceId ? settings?.providerInstances[instanceId]?.customIcon : undefined,
  );
}
