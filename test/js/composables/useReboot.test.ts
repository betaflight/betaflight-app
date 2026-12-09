import { beforeEach, describe, expect, it, vi } from "vitest";
import MSP from "../../../src/js/msp";
import MSPCodes from "../../../src/js/msp/MSPCodes";
import { mspHelper } from "../../../src/js/msp/MSPHelper";
import { reinitializeConnection } from "../../../src/js/connection_session";
import { tabSwitchCleanup } from "../../../src/js/tab_adapters";
import { useReboot } from "../../../src/composables/useReboot";

vi.mock("../../../src/js/msp", () => ({ default: { promise: vi.fn() } }));
vi.mock("../../../src/js/msp/MSPHelper", () => ({ mspHelper: { disableArming: vi.fn() } }));
vi.mock("../../../src/js/connection_session", () => ({ reinitializeConnection: vi.fn() }));
vi.mock("../../../src/js/tab_adapters", () => ({ tabSwitchCleanup: vi.fn((callback: () => void) => callback()) }));
vi.mock("../../../src/js/gui_log", () => ({ gui_log: vi.fn() }));
vi.mock("../../../src/js/localization", () => ({ i18n: { getMessage: (key: string) => key } }));

describe("useReboot.saveAndReboot", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("disables arming, writes the EEPROM, then cleans up the tab and reboots", async () => {
        const order: string[] = [];
        vi.mocked(mspHelper.disableArming).mockImplementation(() => order.push("disarm"));
        vi.mocked(MSP.promise).mockImplementation(async (code) => {
            order.push(code === MSPCodes.MSP_EEPROM_WRITE ? "eeprom" : String(code));
        });
        vi.mocked(tabSwitchCleanup).mockImplementation((callback) => {
            order.push("cleanup");
            callback();
        });
        vi.mocked(reinitializeConnection).mockImplementation(() => {
            order.push("reboot");
            return Promise.resolve(0);
        });

        await useReboot().saveAndReboot();

        expect(order).toEqual(["disarm", "eeprom", "cleanup", "reboot"]);
    });

    it("rejects and does not reboot when the EEPROM write fails", async () => {
        const error = new Error("timeout");
        vi.mocked(MSP.promise).mockRejectedValue(error);

        await expect(useReboot().saveAndReboot()).rejects.toBe(error);

        expect(tabSwitchCleanup).not.toHaveBeenCalled();
        expect(reinitializeConnection).not.toHaveBeenCalled();
    });
});
