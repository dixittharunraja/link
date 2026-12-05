package in.rodix.link;

import in.rodix.link.util.LinkExecutors;

// Routes renderer calls (@LinkMethod by name) and peer packets (by type or prefix) to LinkCore
// and its LinkFeature classes. Split from LinkCore so the plugin is about lifecycle; the tables
// are filled once in the plugin's constructor and only read afterwards.

import app.tauri.plugin.Invoke;

final class LinkCallRouter {
    // Same tag as before the split, so log filters keep matching.
    private static final String TAG = "LinkCore";

    // @LinkMethod name -> handler, and the object (the plugin or one of its features) it runs on.
    private final java.util.Map<String, java.lang.reflect.Method> methods = new java.util.HashMap<>();
    private final java.util.Map<String, Object> methodTargets = new java.util.HashMap<>();
    // Serial: handlers assume one-at-a-time execution, and blocking ones (requestPairing's connect
    // wait) must stay off Tauri's IPC thread.
    private final java.util.concurrent.ExecutorService callExecutor = LinkExecutors.newServerPool("link-call-router", 4);

    // Exact packet type -> handler, filled by the plugin and every feature in the constructor.
    // Families addressed by prefix (link.share.*, link.walkietalkie.*) are in packetPrefixHandlers.
    final java.util.Map<String, LinkCore.PacketHandler> packetHandlers = new java.util.HashMap<>();
    final java.util.LinkedHashMap<String, LinkCore.PacketHandler> packetPrefixHandlers = new java.util.LinkedHashMap<>();

    /** Indexes target's @LinkMethod methods; a name may exist only once across all targets. */
    void registerMethods(Object target) {
        for (java.lang.reflect.Method method : target.getClass().getDeclaredMethods()) {
            if (!method.isAnnotationPresent(LinkMethod.class)) continue;
            method.setAccessible(true);
            if (methods.put(method.getName(), method) != null) {
                throw new IllegalStateException("Duplicate @LinkMethod " + method.getName());
            }
            methodTargets.put(method.getName(), target);
        }
    }

    /** Runs the @LinkMethod the renderer named, off the IPC thread. */
    void call(Invoke invoke) {
        String name = invoke.getArgs().getString("method", null);
        java.lang.reflect.Method method = name != null ? methods.get(name) : null;
        if (method == null) {
            invoke.reject("Unknown Link method: " + name);
            return;
        }
        Object target = methodTargets.get(name);
        callExecutor.execute(() -> {
            try {
                method.invoke(target, new LinkCall(invoke));
            } catch (java.lang.reflect.InvocationTargetException e) {
                Throwable cause = e.getCause() != null ? e.getCause() : e;
                android.util.Log.e(TAG, name + " failed", cause);
                invoke.reject(String.valueOf(cause.getMessage()));
            } catch (ReflectiveOperationException e) {
                invoke.reject("Cannot dispatch " + name + ": " + e);
            }
        });
    }

    void dispatchPacket(String deviceId, LinkPacket packet) {
        if (packet.type == null) return;
        LinkCore.PacketHandler handler = packetHandlers.get(packet.type);
        if (handler == null) {
            for (java.util.Map.Entry<String, LinkCore.PacketHandler> entry : packetPrefixHandlers.entrySet()) {
                if (packet.type.startsWith(entry.getKey())) {
                    handler = entry.getValue();
                    break;
                }
            }
        }
        if (handler != null) handler.handle(deviceId, packet);
    }
}
