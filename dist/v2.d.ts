type AnyRecord = Record<string, any>;
export interface V2PluginDefinition {
    readonly id: string;
    readonly setup: (ctx: AnyRecord) => Promise<(() => void) | void>;
}
/**
 * Creates a native OpenCode v2 plugin definition (`{ id, setup }`).
 */
export declare function createVisionBridgeV2Plugin(deps?: {
    fetchImpl?: typeof fetch;
    env?: NodeJS.ProcessEnv;
}): V2PluginDefinition;
export {};
//# sourceMappingURL=v2.d.ts.map