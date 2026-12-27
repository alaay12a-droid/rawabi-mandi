import { useMemo } from "react";
import { Platform } from "react-native";
import { useAppConfig, BG_THEMES } from "@/context/AppConfigContext";
import colors from "@/constants/colors";

export function useColors() {
  const { config, loaded } = useAppConfig();
  const palette = colors.light;

  return useMemo(() => {
    // Android: config already holds the stored (or default) look from the first frame, so the
    // dark placeholder below is never shown there; it used to flash before the real theme.
    if (!loaded && Platform.OS !== "android") {
      return { ...palette, radius: colors.radius, isLight: false, logoBg: "#1F130A" };
    }
    const themeColors = BG_THEMES[config.bgTheme] ?? BG_THEMES["dark-brown"];
    return {
      ...palette,
      ...themeColors,
      foreground: themeColors.foreground ?? palette.foreground,
      mutedForeground: themeColors.mutedForeground ?? palette.mutedForeground,
      gold: config.accentColor,
      accent: config.accentColor,
      radius: colors.radius,
      isLight: themeColors.isLight ?? false,
      logoBg: config.logoBg,
    };
  }, [config, loaded]); // palette is a module constant — always stable
}
