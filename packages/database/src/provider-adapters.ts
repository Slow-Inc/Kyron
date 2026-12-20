import {
  type AdapterStatus,
  type IntegrationCapability,
  PROVIDER_CATALOG,
  type ProviderId,
} from "@kyron/contracts";
import { ValidationError } from "./access.ts";

export interface ProviderRuntimeAdapter {
  readonly provider: ProviderId;
  readonly capabilities: readonly IntegrationCapability[];
  healthCheck(): Promise<{ ok: boolean; detail: string }>;
}

export class ProviderAdapterRegistry {
  private readonly adapters = new Map<ProviderId, ProviderRuntimeAdapter>();

  register(adapter: ProviderRuntimeAdapter): void {
    const catalogEntry = PROVIDER_CATALOG.find((entry) => entry.provider === adapter.provider);
    if (!catalogEntry) {
      throw new ValidationError(`Unknown provider in catalog: ${adapter.provider}`);
    }
    const unsupported = adapter.capabilities.filter(
      (cap) => !catalogEntry.supportedCapabilities.includes(cap),
    );
    if (unsupported.length > 0) {
      throw new ValidationError(
        `Adapter ${adapter.provider} declared unsupported capabilities: ${unsupported.join(", ")}`,
      );
    }
    this.adapters.set(adapter.provider, adapter);
  }

  get(provider: ProviderId, capability?: IntegrationCapability): ProviderRuntimeAdapter | null {
    const adapter = this.adapters.get(provider);
    if (!adapter) return null;
    if (capability && !adapter.capabilities.includes(capability)) return null;
    return adapter;
  }

  listStatus(): Array<{
    provider: ProviderId;
    label: string;
    catalogStatus: AdapterStatus;
    registered: boolean;
    capabilities: readonly IntegrationCapability[];
  }> {
    return PROVIDER_CATALOG.map((entry) => {
      const registered = this.adapters.get(entry.provider);
      return {
        provider: entry.provider,
        label: entry.label,
        catalogStatus: entry.adapterStatus,
        registered: Boolean(registered),
        capabilities: registered ? registered.capabilities : entry.supportedCapabilities,
      };
    });
  }
}
