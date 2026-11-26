# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Keep Capacitor WebView JS bridge and plugin classes for R8 / release builds
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.getcapacitor.** { *; }
-keep class bd.landarchive.lrgetbdpro.** { *; }
-keepattributes SourceFile,LineNumberTable,*Annotation*

