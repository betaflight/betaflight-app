import { describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// The capabilities of each real transport class.
//
// The flags replace the old platform tests: AutoBackup tested a "capacitor-" path prefix, and
// canOpen() read a _hasRawTcp field. A wrong flag changes what the app does on one platform
// (for example, a backup on Android loses the device), so this table pins each value.
//
// The native APIs are mocked so that each constructor runs without a device or a plugin.
// ---------------------------------------------------------------------------

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@capacitor/core", () => ({
    Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
    registerPlugin: () => undefined,
}));
vi.mock("../../src/stores/appInfo", () => ({ useAppInfoStore: () => ({ operatingSystem: "Linux" }) }));
vi.mock("../../src/js/localization", () => ({ i18n: { getMessage: (key: string) => key } }));
vi.mock("../../src/js/gui_log", () => ({ gui_log: vi.fn() }));

const TRANSPORTS = [
    ["WebSerial", { permissionPrompt: true, serialOptions: true, backupSupported: true }],
    ["WebBluetooth", { permissionPrompt: true }],
    ["WebSocket", {}],
    ["VirtualSerial", {}],
    ["TauriSerial", { permissionPrompt: true, serialOptions: true, backupSupported: true }],
    ["TauriTcp", { rawTcp: true }],
    ["TauriBle", { permissionPrompt: true }],
    // No backupSupported: a close of the port on Android loses the device.
    ["CapacitorSerial", { permissionPrompt: true, serialOptions: true }],
    ["CapacitorTcp", { rawTcp: true }],
    ["CapacitorBle", { permissionPrompt: true }],
] as const;

describe("transport capabilities", () => {
    it.each(TRANSPORTS)("%s declares its capabilities", async (name, flags) => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(console, "log").mockImplementation(() => {});
        const { default: Transport } = await import(`../../src/js/protocols/${name}.ts`);

        const transport = new Transport({ monitorDevices: false });

        expect(transport.capabilities).toEqual({
            rawTcp: false,
            permissionPrompt: false,
            serialOptions: false,
            backupSupported: false,
            ...flags,
        });
        vi.restoreAllMocks();
    });
});
