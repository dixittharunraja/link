package in.rodix.link;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;

import in.rodix.link.crypto.LinkPairingProtocol;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

/**
 * The phone's half of the shared protocol contract (src-tauri/fixtures/protocol/contract.json): every case goes
 * through the parser the phone really uses. core/tests/protocol_contract.rs runs the same file through the PC's
 * parser, so the two apps cannot drift apart on these messages.
 */
public class LinkProtocolContractTest {

    private static JSONObject contract() throws Exception {
        // Tests run from the module folder (src-tauri/gen/android/app); the file lives in src-tauri/fixtures.
        File dir = new File("").getAbsoluteFile();
        for (int up = 0; up < 6 && dir != null; up++, dir = dir.getParentFile()) {
            File f = new File(dir, "fixtures/protocol/contract.json");
            if (f.exists()) return new JSONObject(new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8));
        }
        throw new IllegalStateException("fixtures/protocol/contract.json not found above " + new File("").getAbsolutePath());
    }

    @Test
    public void packetLinesAreReadAsTheContractSays() throws Exception {
        JSONArray cases = contract().getJSONArray("framing");
        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i);
            String name = c.getString("name");
            LinkPacket packet = LinkPacket.parse(c.getString("line"));
            if (!c.getBoolean("valid")) {
                assertNull(name, packet);
                continue;
            }
            assertNotNull(name, packet);
            assertEquals(name, c.getString("type"), packet.type);
            if (c.has("id")) assertEquals(name, c.getLong("id"), packet.id);
            assertEquals(name, c.has("payloadSize") ? Long.valueOf(c.getLong("payloadSize")) : null, packet.payloadSize);
        }
    }

    @Test
    public void pairRequestsAreJudgedAsTheContractSays() throws Exception {
        JSONArray cases = contract().getJSONArray("pairRequests");
        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i);
            String name = c.getString("name");
            JSONObject body = c.getJSONObject("body");
            Object version = body.opt("v");
            assertEquals(name, c.getBoolean("speaksV2"), LinkPairingProtocol.Incoming.speaksV2(version));
            String outcome;
            try {
                LinkPairingProtocol.Incoming.fromRequest(version, body.optString("commit", null), 1_700_000_000L, new byte[32], 0L);
                outcome = "ok";
            } catch (LinkPairingProtocol.RefusedException e) {
                outcome = e.reason == LinkPairingProtocol.Refusal.VERSION_MISMATCH ? "version" : "malformed";
            }
            assertEquals(name, c.getString("outcome"), outcome);
        }
    }

    @Test
    public void deviceTypesInPoolListsAreJudgedAsTheContractSays() throws Exception {
        JSONArray cases = contract().getJSONArray("deviceTypes");
        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i);
            assertEquals(c.getString("name"), c.getBoolean("valid"), LinkShareShortcuts.validDeviceType(c.getString("type")));
        }
    }

    @Test
    public void rendezvousAddressesAndSignaturesMatchTheContract() throws Exception {
        JSONObject c = contract().getJSONObject("rendezvous");
        String hex = c.getString("certHex");
        byte[] cert = new byte[hex.length() / 2];
        for (int i = 0; i < cert.length; i++) cert[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        assertEquals(c.getString("address"), in.rodix.link.net.LinkRendezvous.address(cert));
        assertEquals(c.getString("signed"), in.rodix.link.net.LinkRendezvous.signedMessage(c.getString("nonce")));
    }

    @Test
    public void rendezvousSignalsAreReadAsTheContractSays() throws Exception {
        JSONArray cases = contract().getJSONArray("rendezvousSignals");
        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i);
            String name = c.getString("name");
            in.rodix.link.net.LinkRendezvous.Signal s = in.rodix.link.net.LinkRendezvous.parseSignal(c.getJSONObject("data"));
            if (!c.getBoolean("valid")) {
                assertNull(name, s);
                continue;
            }
            assertNotNull(name, s);
            assertEquals(name, c.getString("kind"), s.offer ? "offer" : "answer");
            assertEquals(name, c.getString("session"), s.session);
            assertEquals(name, c.getString("sdp"), s.sdp);
        }
    }
}
