import type { CapacitorConfig } from "@capacitor/cli";
const config: CapacitorConfig = {
  appId: "com.eutimea.app",
  appName: "eutimea",
  webDir: "dist",
  server: { androidScheme: "https", iosScheme: "capacitor", hostname: "localhost" },
  android: { allowMixedContent: false },
  plugins: {
    CapacitorHttp: { enabled: true },
    // Only Google from this plugin: Apple on iOS has its own plugin (EutimeaApple), and the other
    // providers' SDKs (Facebook above all) must not be bundled.
    SocialLogin: { providers: { google: true, apple: false, facebook: false, twitter: false } },
    LocalNotifications: { smallIcon: "ic_stat_eutimea", presentationOptions: ["badge", "sound", "banner", "list"] },
  },
};
export default config;
