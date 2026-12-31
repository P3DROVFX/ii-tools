package dev.ii.tools.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PcMixTest {
    private val edits = MixEditorState(open = true, pc = "desktop", dirty = true)

    @Test
    fun `edits are only saved on the PC they came from`() {
        assertNull(edits.saveProblem(selected = "desktop", online = true))
        assertEquals("offline", edits.saveProblem(selected = "desktop", online = false))
        assertEquals(PcMix.OTHER_PC, edits.saveProblem(selected = "laptop", online = true))
        assertEquals(PcMix.OTHER_PC, edits.saveProblem(selected = null, online = false))
    }
}
