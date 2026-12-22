# The bridge finds the debug SDK by class name at runtime. If a host
# app minifies its debug build, the SDK entry point must keep its name
# and members or the lookup fails and the adapter stays a no op.
# In release builds the class is absent, so the dontwarn keeps the
# keep rule quiet there.
-keep class com.droidbridge.debug.DroidBridge { *; }
-dontwarn com.droidbridge.debug.**
