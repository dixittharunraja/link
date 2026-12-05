package in.rodix.link.util;

// A value that many threads read without a lock and a few replace under one: readers get the
// published object, which is never changed once published; a writer copies what it was given,
// persists the copy, and only then swaps the reference. LinkDevicePermissions keeps its in-memory
// permission file this way (check() runs on packet threads for every gated broadcast). Generic and
// Android-free so local JVM tests can pin the guarantees, which org.json stubs would not allow.

public final class LinkCopyOnWrite<T> {
    /** Reads the value when none is published yet; must not throw (fall back to an empty value). */
    public interface Loader<T> {
        public T load();
    }

    /** Makes a private copy, so a caller that keeps using its object cannot change the published one. */
    public interface Copier<T> {
        public T copy(T value) throws Exception;
    }

    /** Persists a snapshot; if it throws, the old value stays published. */
    public interface Writer<T> {
        public void write(T snapshot) throws Exception;
    }

    private volatile T current;
    private final Object lock;

    /** @param lock the writers' lock; callers that read-modify-write hold it around get() and publish(). */
    public LinkCopyOnWrite(Object lock) {
        this.lock = lock;
    }

    /** The published value, loading it once on first use. Shared and read-only. */
    public T get(Loader<T> loader) {
        T value = current;
        if (value != null) return value;
        synchronized (lock) {
            if (current != null) return current;
            T loaded = loader.load();
            current = loaded;
            return loaded;
        }
    }

    /** Drops the published value, so the next get() loads it again (tests switching storage). */
    public void reset() {
        synchronized (lock) {
            current = null;
        }
    }

    /** Copies, persists and publishes value; on a failure nothing is published and the error is thrown. */
    public void publish(T value, Copier<T> copier, Writer<T> writer) throws Exception {
        synchronized (lock) {
            T snapshot = copier.copy(value);
            writer.write(snapshot);
            current = snapshot;
        }
    }
}
