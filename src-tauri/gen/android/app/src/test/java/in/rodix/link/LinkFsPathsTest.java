package in.rodix.link;

import in.rodix.link.security.LinkFsPaths;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

import org.junit.Assume;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

// Local JVM tests for the file server's path policy (LinkFsPaths). A paired device names absolute
// paths; these rules decide what it may touch. The containment vectors use Android-style paths and
// run anywhere; the on-disk tests use a temp folder, and the few that need '/' as the separator
// (LinkPolicy.isWithinRoot joins with '/', as Android does) are skipped on Windows.
public class LinkFsPathsTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private static final List<String> ROOTS = Arrays.asList("/storage/emulated/0", "/storage/1A2B-3C4D");

    private static void assumeSlashSeparator() {
        Assume.assumeTrue("needs '/' as the file separator, as on Android", File.separatorChar == '/');
    }

    // ---- Containment on canonical paths ----

    @Test
    public void pathsInsideAnyRootAreAllowed() {
        assertTrue(LinkFsPaths.isCanonicalWithinRoots("/storage/emulated/0", ROOTS));
        assertTrue(LinkFsPaths.isCanonicalWithinRoots("/storage/emulated/0/DCIM/Camera/a.jpg", ROOTS));
        assertTrue(LinkFsPaths.isCanonicalWithinRoots("/storage/1A2B-3C4D/Music", ROOTS));
    }

    @Test
    public void aPrefixSiblingIsNotInsideTheRoot() {
        // "/sdcard2" starts with "/sdcard" as a string but is a different folder.
        List<String> roots = Collections.singletonList("/sdcard");
        assertTrue(LinkFsPaths.isCanonicalWithinRoots("/sdcard/x", roots));
        assertFalse(LinkFsPaths.isCanonicalWithinRoots("/sdcard2", roots));
        assertFalse(LinkFsPaths.isCanonicalWithinRoots("/sdcard2/x", roots));
        assertFalse(LinkFsPaths.isCanonicalWithinRoots("/storage/emulated/01/x", ROOTS));
    }

    @Test
    public void parentsAndUnrelatedTreesAreRefused() {
        assertFalse(LinkFsPaths.isCanonicalWithinRoots("/storage/emulated", ROOTS));
        assertFalse(LinkFsPaths.isCanonicalWithinRoots("/storage", ROOTS));
        assertFalse(LinkFsPaths.isCanonicalWithinRoots("/", ROOTS));
        assertFalse(LinkFsPaths.isCanonicalWithinRoots("/data/data/in.rodix.link/files/key.pem", ROOTS));
    }

    @Test
    public void noRootsMeansNothingIsAllowed() {
        assertFalse(LinkFsPaths.isCanonicalWithinRoots("/storage/emulated/0", Collections.<String>emptyList()));
        // An empty root (an unresolvable volume that slipped through) must not match everything.
        assertFalse(LinkFsPaths.isCanonicalWithinRoots("/anything", Collections.singletonList("")));
    }

    @Test
    public void aRootWithATrailingSlashStillContainsItsChildren() {
        List<String> roots = Collections.singletonList("/");
        assertTrue(LinkFsPaths.isCanonicalWithinRoots("/x", roots));
        assertFalse(LinkFsPaths.isCanonicalWithinRoots(null, roots));
    }

    // ---- Canonicalisation on a real folder ----

    @Test
    public void nullOrEmptyPathIsRefused() throws Exception {
        List<String> roots = Collections.singletonList(tmp.getRoot().getCanonicalPath());
        assertFalse(LinkFsPaths.isPathAllowed(null, roots));
        // "" resolves to the working directory, which is not under the temp root.
        assertFalse(LinkFsPaths.isPathAllowed("", roots));
    }

    @Test
    public void dotDotOutOfTheRootIsRefused() throws Exception {
        File root = tmp.newFolder("sdcard");
        tmp.newFolder("sdcard2");
        List<String> roots = Collections.singletonList(root.getCanonicalPath());
        String sep = File.separator;
        assertFalse(LinkFsPaths.isPathAllowed(root.getPath() + sep + ".." + sep + "sdcard2" + sep + "x.txt", roots));
        assertFalse(LinkFsPaths.isPathAllowed(root.getPath() + sep + "a" + sep + ".." + sep + "..", roots));
        assertFalse(LinkFsPaths.isPathAllowed(tmp.getRoot().getPath() + sep + "sdcard2", roots));
    }

    @Test
    public void dotDotThatStaysInsideResolvesToTheRoot() throws Exception {
        File root = tmp.newFolder("sdcard");
        List<String> roots = Collections.singletonList(root.getCanonicalPath());
        String sep = File.separator;
        assertTrue(LinkFsPaths.isPathAllowed(root.getPath(), roots));
        assertTrue(LinkFsPaths.isPathAllowed(root.getPath() + sep + "DCIM" + sep + "..", roots));
        assertTrue(LinkFsPaths.isPathAllowed(root.getPath() + sep + ".", roots));
    }

    @Test
    public void filesInsideTheRootIncludingNotYetCreatedOnesAreAllowed() throws Exception {
        assumeSlashSeparator();
        File root = tmp.newFolder("sdcard");
        List<String> roots = Collections.singletonList(root.getCanonicalPath());
        assertTrue(LinkFsPaths.isPathAllowed(root.getPath() + "/DCIM/a.jpg", roots));
        // A create names a path that does not exist yet.
        assertTrue(LinkFsPaths.isPathAllowed(root.getPath() + "/new/folder/b.txt", roots));
        assertTrue(LinkFsPaths.isPathAllowed(root.getPath() + "/x/../y.txt", roots));
    }

    @Test
    public void aSymlinkPointingOutOfTheRootIsJudgedByItsTarget() throws Exception {
        assumeSlashSeparator();
        File root = tmp.newFolder("sdcard");
        File outside = tmp.newFolder("private");
        File link = new File(root, "innocent");
        try {
            Files.createSymbolicLink(link.toPath(), outside.toPath());
        } catch (Exception e) {
            Assume.assumeNoException("symlinks are not available here", e);
        }
        List<String> roots = Collections.singletonList(root.getCanonicalPath());
        assertFalse(LinkFsPaths.isPathAllowed(link.getPath() + "/secret.txt", roots));
        assertFalse(LinkFsPaths.isPathAllowed(link.getPath(), roots));
    }

    @Test
    public void canonicalOrNullResolvesDotSegments() throws Exception {
        File root = tmp.newFolder("vol");
        assertEquals(root.getCanonicalPath(),
            LinkFsPaths.canonicalOrNull(new File(root, "a" + File.separator + "..")));
        // Nothing to resolve against a NUL byte: the root is dropped rather than trusted.
        assertNull(LinkFsPaths.canonicalOrNull(new File(root, "bad\0name")));
    }

    // ---- Names ----

    @Test
    public void storageAliasesAreNotListedAsExtraVolumes() {
        assertFalse(LinkFsPaths.isSecondaryVolumeName("self"));
        assertFalse(LinkFsPaths.isSecondaryVolumeName("emulated"));
        assertTrue(LinkFsPaths.isSecondaryVolumeName("1A2B-3C4D"));
        // Exact names only: case and look-alikes are real volumes.
        assertTrue(LinkFsPaths.isSecondaryVolumeName("Emulated"));
        assertTrue(LinkFsPaths.isSecondaryVolumeName("self2"));
    }

    @Test
    public void imagesAreRecognisedByExtensionIgnoringCase() {
        for (String name : new String[]{"a.jpg", "a.JPEG", "b.png", "c.webp", "d.gif", "e.bmp", "f.HEIC", "g.heif", "x.y.jpg"}) {
            assertTrue(name, LinkFsPaths.isImageName(name));
        }
    }

    @Test
    public void nonImagesAndOddNamesAreNotImages() {
        for (String name : new String[]{"", "jpg", "a.", "a.jpg.txt", "a.mp4", "a.jpgx", "photo"}) {
            assertFalse(name, LinkFsPaths.isImageName(name));
        }
        // A dot file named like an extension is still matched by extension; the hidden-name rule drops it.
        assertTrue(LinkFsPaths.isImageName(".jpg"));
        assertTrue(LinkFsPaths.isHiddenName(".jpg"));
    }

    @Test
    public void dotFilesAreHidden() {
        assertTrue(LinkFsPaths.isHiddenName(".thumbnails"));
        assertTrue(LinkFsPaths.isHiddenName(".nomedia"));
        assertFalse(LinkFsPaths.isHiddenName("IMG_0001.jpg"));
        assertFalse(LinkFsPaths.isHiddenName("a.b"));
    }

    // ---- Acting on the checked file ----

    @Test
    public void resolveAllowedDeniesNullEmptyAndOutsidePaths() throws Exception {
        File root = tmp.newFolder("root");
        File outside = tmp.newFile("outside.txt");
        List<String> roots = Collections.singletonList(root.getCanonicalPath());
        assertNull(LinkFsPaths.resolveAllowed(null, roots));
        assertNull(LinkFsPaths.resolveAllowed("", roots));
        assertNull(LinkFsPaths.resolveAllowed(outside.getPath(), roots));
        assertNull(LinkFsPaths.resolveAllowed(new File(root, ".." + File.separator + "outside.txt").getPath(), roots));
    }

    @Test
    public void resolveAllowedReturnsTheCanonicalFileInsideTheRoot() throws Exception {
        assumeSlashSeparator();
        File root = tmp.newFolder("root");
        File sub = new File(root, "a");
        assertTrue(sub.mkdir());
        List<String> roots = Collections.singletonList(root.getCanonicalPath());
        File resolved = LinkFsPaths.resolveAllowed(new File(root, "a/../a/new.txt").getPath(), roots);
        // Not created yet, still resolvable: create and write paths need that.
        assertEquals(new File(sub, "new.txt").getCanonicalPath(), resolved.getPath());
    }

    @Test
    public void resolveAllowedFollowsASymlinkAndDeniesOneLeavingTheRoot() throws Exception {
        assumeSlashSeparator();
        File root = tmp.newFolder("root");
        File secret = tmp.newFolder("secret");
        File inside = new File(root, "photo.jpg");
        assertTrue(inside.createNewFile());
        Files.createSymbolicLink(new File(root, "alias.jpg").toPath(), inside.toPath());
        Files.createSymbolicLink(new File(root, "escape").toPath(), secret.toPath());
        List<String> roots = Collections.singletonList(root.getCanonicalPath());

        // The action gets the target, so a later swap of the link cannot redirect it.
        assertEquals(inside.getCanonicalPath(), LinkFsPaths.resolveAllowed(new File(root, "alias.jpg").getPath(), roots).getPath());
        assertNull(LinkFsPaths.resolveAllowed(new File(root, "escape/new.txt").getPath(), roots));
    }

    @Test
    public void stillWithinRootsCatchesAFolderSwappedForASymlink() throws Exception {
        assumeSlashSeparator();
        File root = tmp.newFolder("root");
        File secret = tmp.newFolder("secret");
        File dir = new File(root, "dir");
        assertTrue(dir.mkdir());
        List<String> roots = Collections.singletonList(root.getCanonicalPath());
        File checked = LinkFsPaths.resolveAllowed(new File(dir, "upload.bin").getPath(), roots);
        assertTrue(LinkFsPaths.stillWithinRoots(checked.getPath(), roots));

        // Between the check and the open, "dir" becomes a link out of the root.
        assertTrue(dir.delete());
        Files.createSymbolicLink(dir.toPath(), secret.toPath());
        assertFalse(LinkFsPaths.stillWithinRoots(checked.getPath(), roots));
    }

    @Test
    public void stillWithinRootsDeniesAPathOutsideTheRoots() throws Exception {
        File root = tmp.newFolder("root");
        File outside = tmp.newFile("elsewhere.bin");
        assertFalse(LinkFsPaths.stillWithinRoots(outside.getCanonicalPath(), Collections.singletonList(root.getCanonicalPath())));
    }
}
