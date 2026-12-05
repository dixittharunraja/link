package in.rodix.link;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import java.io.File;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

// Local JVM tests for the explorer's naming rules (LinkRemotePaths): remote paths from a PC or a
// phone, local copies that never overwrite, and thumbnail cache keys.
public class LinkRemotePathsTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    @Test
    public void joinAddsOneSeparator() {
        assertEquals("/storage/emulated/0/DCIM", LinkRemotePaths.join("/storage/emulated/0", "DCIM"));
        assertEquals("/storage/emulated/0/DCIM", LinkRemotePaths.join("/storage/emulated/0/", "DCIM"));
        // A PC drive root already ends in a backslash; the rest of a PC path uses '/', which Windows accepts.
        assertEquals("C:\\Users", LinkRemotePaths.join("C:\\", "Users"));
        assertEquals("C:\\Users/me", LinkRemotePaths.join("C:\\Users", "me"));
        assertEquals("/x", LinkRemotePaths.join("/", "x"));
    }

    @Test
    public void baseNameHonoursBothSeparators() {
        assertEquals("a.jpg", LinkRemotePaths.baseName("/storage/emulated/0/DCIM/a.jpg"));
        assertEquals("report.docx", LinkRemotePaths.baseName("C:\\Users\\me\\report.docx"));
        assertEquals("b.txt", LinkRemotePaths.baseName("C:\\Users/me\\x/b.txt"));
        assertEquals("plain", LinkRemotePaths.baseName("plain"));
        // A root has no name; callers substitute "download" / "document".
        assertEquals("", LinkRemotePaths.baseName("C:\\"));
        assertEquals("", LinkRemotePaths.baseName("/"));
        assertEquals("", LinkRemotePaths.baseName(""));
    }

    @Test
    public void uniqueDestFileKeepsAFreeName() {
        assertEquals(new File(tmp.getRoot(), "a.txt"), LinkRemotePaths.uniqueDestFile(tmp.getRoot(), "a.txt"));
    }

    @Test
    public void uniqueDestFileNumbersBeforeTheExtension() throws Exception {
        tmp.newFile("a.txt");
        tmp.newFile("a (1).txt");
        assertEquals(new File(tmp.getRoot(), "a (2).txt"), LinkRemotePaths.uniqueDestFile(tmp.getRoot(), "a.txt"));
        tmp.newFile("archive.tar.gz");
        assertEquals(new File(tmp.getRoot(), "archive.tar (1).gz"), LinkRemotePaths.uniqueDestFile(tmp.getRoot(), "archive.tar.gz"));
    }

    @Test
    public void uniqueDestFileTreatsALeadingDotAsPartOfTheName() throws Exception {
        tmp.newFile(".bashrc");
        tmp.newFolder("Photos");
        assertEquals(new File(tmp.getRoot(), ".bashrc (1)"), LinkRemotePaths.uniqueDestFile(tmp.getRoot(), ".bashrc"));
        // A folder with no extension (a folder download) is numbered too.
        assertEquals(new File(tmp.getRoot(), "Photos (1)"), LinkRemotePaths.uniqueDestFile(tmp.getRoot(), "Photos"));
    }

    @Test
    public void thumbKeyIsStableHexAndChangesWithEveryInput() throws Exception {
        String key = LinkRemotePaths.thumbKey("dev", "/a.jpg", 10, 20, 256);
        assertEquals(32, key.length());
        assertTrue(key.matches("[0-9a-f]{32}"));
        assertEquals(key, LinkRemotePaths.thumbKey("dev", "/a.jpg", 10, 20, 256));
        assertNotEquals(key, LinkRemotePaths.thumbKey("dev2", "/a.jpg", 10, 20, 256));
        assertNotEquals(key, LinkRemotePaths.thumbKey("dev", "/b.jpg", 10, 20, 256));
        assertNotEquals(key, LinkRemotePaths.thumbKey("dev", "/a.jpg", 11, 20, 256));
        assertNotEquals(key, LinkRemotePaths.thumbKey("dev", "/a.jpg", 10, 21, 256));
        assertNotEquals(key, LinkRemotePaths.thumbKey("dev", "/a.jpg", 10, 20, 512));
    }

    @Test
    public void thumbKeyIsTheFirstHalfOfASha256() throws Exception {
        // SHA-256("d\np\n1\n2\n256"): pins the cache layout so a refactor does not orphan every cached thumbnail.
        byte[] digest = java.security.MessageDigest.getInstance("SHA-256")
            .digest("d\np\n1\n2\n256".getBytes(java.nio.charset.StandardCharsets.UTF_8));
        StringBuilder hex = new StringBuilder();
        for (int i = 0; i < 16; i++) hex.append(String.format("%02x", digest[i]));
        assertEquals(hex.toString(), LinkRemotePaths.thumbKey("d", "p", 1, 2, 256));
    }
}
