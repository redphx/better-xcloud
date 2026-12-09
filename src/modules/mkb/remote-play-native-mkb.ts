import { GlobalPref } from "@/enums/pref-keys";
import { RemotePlayNativeMkbMode } from "@/enums/pref-values";
import { BX_FLAGS } from "@/utils/bx-flags";
import { BxLogger } from "@/utils/bx-logger";
import { STATES } from "@/utils/global";
import { getGlobalPref } from "@/utils/pref-utils";
import { EmulatedMkbHandler } from "./mkb-handler";

// Response item of the "/v2/titles/inputconfigs" request
type RemotePlayInputConfig = {
    titleId?: string;
    productId?: string;
    xboxTitleId?: string | number;
    supportedInputTypes?: string[];
};

const MKB_INPUT_TYPE = 'MKB';

/*
 * Native Mouse & Keyboard for Remote Play.
 * The official client never enables MKB for Remote Play: titleInfo is undefined so
 * the MouseAndKeyboardManager always thinks the title doesn't support it.
 * Every time the console switches to a new title, the client fetches that title's input
 * configs and passes them to handleRemotePlayTitleInputConfig(), which we patch to call
 * handleInputConfig() to toggle native MKB on/off for the current title.
 */
export class RemotePlayNativeMkb {
    private static readonly LOG_TAG = 'RemotePlayNativeMkb';

    static isEnabled() {
        // Always OFF on unsupported devices (see the setting's definition)
        return getGlobalPref(GlobalPref.REMOTE_PLAY_NATIVE_MKB_MODE) !== RemotePlayNativeMkbMode.OFF;
    }

    private static hasMkbSupport(config: RemotePlayInputConfig | null | undefined): boolean {
        // Some games support MKB on console without declaring it in their input configs (e.g. Overwatch 2)
        if (getGlobalPref(GlobalPref.REMOTE_PLAY_NATIVE_MKB_MODE) === RemotePlayNativeMkbMode.ALL_GAMES) {
            return true;
        }

        if (!config) {
            return false;
        }

        if (config.supportedInputTypes?.includes(MKB_INPUT_TYPE)) {
            return true;
        }

        // The forced list contains Store IDs, but check every known ID just in case
        const forcedTitles = BX_FLAGS.ForceNativeMkbTitles || [];
        return [config.productId, config.titleId, config.xboxTitleId].some(id => typeof id !== 'undefined' && forcedTitles.includes(String(id)));
    }

    private static toggleEmulatedMkb(enable: boolean) {
        const handler = EmulatedMkbHandler.getInstance();
        if (!handler) {
            return;
        }

        if (!enable) {
            handler.destroy();
        } else if (STATES.isPlaying && !handler.isInitialized()) {
            // Before "state.playing", it will be initialized by EmulatedMkbHandler.setupEvents()
            handler.init();
        }
    }

    /*
     * The client only creates its MouseManager when the stream starts with "enableMouseInput" on
     * (see patchRemotePlayMkb), and it sends mouse input whenever the pointer is locked,
     * so its listeners must be detached while native MKB is inactive (e.g. while emulating MKB).
     */
    static syncMouseManager() {
        if (!RemotePlayNativeMkb.isEnabled()) {
            return;
        }

        const mouseManager = window.BX_EXPOSED.streamSession?.stream?.inputManager?.mouseManager;
        if (!mouseManager) {
            return;
        }

        if (STATES.currentStream.remotePlayNativeMkb) {
            mouseManager.start();
        } else {
            mouseManager.stop();
        }
    }

    private static async updateGameStream(gameStream: any, enable: boolean) {
        const manager = gameStream?.mouseAndKeyboardManager;
        if (manager) {
            // Handle pointer lock & keyboard lock like with xCloud games
            manager.titleInfo = enable ? { details: { supportedInputTypes: [MKB_INPUT_TYPE] } } : undefined;
        }

        await gameStream?.session?.updateInputConfigurationAsync({
            enableMouseInput: enable,
            enableKeyboardInput: enable,
        });
    }

    static async handleInputConfig(gameStream: any, config: RemotePlayInputConfig | null) {
        if (!RemotePlayNativeMkb.isEnabled()) {
            return;
        }

        const enable = RemotePlayNativeMkb.hasMkbSupport(config);
        BxLogger.info(RemotePlayNativeMkb.LOG_TAG, 'handleInputConfig', enable, config);

        const currentStream = STATES.currentStream;
        // Called frequently (e.g. on every title change), only update when the state changes
        if (enable === !!currentStream.remotePlayNativeMkb) {
            RemotePlayNativeMkb.syncMouseManager();
            return;
        }

        currentStream.remotePlayNativeMkb = enable;
        RemotePlayNativeMkb.syncMouseManager();

        try {
            // Avoid double inputs: never run native & emulated MKB at the same time
            if (enable) {
                RemotePlayNativeMkb.toggleEmulatedMkb(false);
                await RemotePlayNativeMkb.updateGameStream(gameStream, true);
            } else {
                await RemotePlayNativeMkb.updateGameStream(gameStream, false);
                RemotePlayNativeMkb.toggleEmulatedMkb(true);
            }
        } catch (e) {
            BxLogger.error(RemotePlayNativeMkb.LOG_TAG, e);
        }
    }
}
