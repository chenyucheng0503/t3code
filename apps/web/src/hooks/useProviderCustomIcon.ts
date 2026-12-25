import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId, ServerSettings } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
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
