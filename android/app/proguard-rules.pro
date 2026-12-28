# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# Glance finds a widget's ids by the class name of its GlanceAppWidget and runs taps by the class
# name of their ActionCallback. Merged or renamed by R8, one provider drew over the others (widgets
# turned into Ritmo semanal) and taps lost their widget after an update.
-keep class com.eutimea.app.widgets.** extends androidx.glance.appwidget.GlanceAppWidget { *; }
-keep class com.eutimea.app.widgets.** implements androidx.glance.appwidget.action.ActionCallback { *; }

# Capacitor reads @CapacitorPlugin and its nested @Permission array by reflection at runtime
# (PluginHandle, Bridge.getPermissionStates). R8 otherwise obfuscates the annotation interfaces
# and permission checks answer empty in release builds.
-keep @interface com.getcapacitor.annotation.** { *; }
-keep enum com.getcapacitor.** { *; }
