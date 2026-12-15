package dev.ii.tools.link.relay

import dev.ii.tools.link.PairedPc
import dev.ii.tools.link.PeerRole
import dev.ii.tools.link.Wake
import dev.ii.tools.update.ReleaseParser
import dev.ii.tools.update.SemVer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RelayTest {
    @Test
    fun selfSignedIdentityGeneratesValidCertAndSha256() {
        val id = RelayIdentity.generate()
        assertEquals(64, id.fingerprint.length)
        assertTrue(id.fingerprint.all { it in '0'..'9' || it in 'a'..'f' })
        id.certificate.checkValidity()
        id.certificate.verify(id.certificate.publicKey)
        assertNotNull(id.createSslContext())
    }

    @Test
    fun qrEncoderHandlesPairingUriLengths() {
        val uri = "iilink://pair?v=1&h=192.168.18.181,100.64.0.12&p=47210&fp=${"a".repeat(64)}&s=${"b".repeat(32)}&n=Galaxy%20S23"
        val matrix = QrEncoder.encode(uri)
        assertTrue(matrix.size >= 45)
        assertEquals(matrix.size * matrix.size, matrix.dark.size)
        // Top-left finder pattern center (3, 3) is always dark.
        assertTrue(matrix[3, 3])
        // Separator ring around top-left finder (7, 0) is always light.
        assertFalse(matrix[7, 0])
    }

    @Test
    fun normalizeMacValidatesAndLowercases() {
        assertEquals("02:ab:cd:ef:01:23", Wake.normalizeMac("02:AB:cd:EF:01:23"))
        assertEquals("02:ab:cd:ef:01:23", Wake.normalizeMac("02-AB-cd-EF-01-23"))
        assertNull(Wake.normalizeMac("not-a-mac"))
        assertNull(Wake.normalizeMac("02:ab:cd:ef:01"))
        assertNull(Wake.normalizeMac("02:ab:cd:ef:01:zz"))
    }

    @Test
    fun pairedPcRelayTargetAuthorizationWorks() {
        val allRelay = PairedPc("1", "t", "fp-r1", listOf("192.168.1.2"), 47210, "Relay", role = PeerRole.RELAY, relayAllPcs = true)
        assertTrue(allRelay.allowsWakeFor("pc-a"))
        assertTrue(allRelay.allowsWakeFor("pc-b"))

        val explicitRelay = allRelay.copy(relayAllPcs = false, relayTargets = setOf("pc-a"))
        assertTrue(explicitRelay.allowsWakeFor("pc-a"))
        assertFalse(explicitRelay.allowsWakeFor("pc-b"))

        val disabledRelay = allRelay.copy(relayAllPcs = false, relayTargets = emptySet())
        assertFalse(disabledRelay.allowsWakeFor("pc-a"))

        val normalPc = allRelay.copy(role = PeerRole.PC)
        assertFalse(normalPc.allowsWakeFor("pc-a"))
    }

    @Test
    fun releaseParserFiltersRelayTags() {
        assertTrue(ReleaseParser.isAndroidReleaseTag("v1.7.0"))
        assertTrue(ReleaseParser.isAndroidReleaseTag("1.7.0"))
        assertTrue(ReleaseParser.isAndroidReleaseTag("V2.0.1"))
        assertFalse(ReleaseParser.isAndroidReleaseTag("relay-v0.1.0"))
        assertFalse(ReleaseParser.isAndroidReleaseTag("relay-v2.0.0"))
        assertFalse(ReleaseParser.isAndroidReleaseTag("ii-link-e4e80bc"))
        assertFalse(ReleaseParser.isAndroidReleaseTag(""))
        assertEquals(SemVer(1, 7, 0), SemVer.parse("v1.7.0"))
    }
}
