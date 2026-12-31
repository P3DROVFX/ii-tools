package dev.ii.tools.live

import org.junit.Assert.assertEquals
import org.junit.Test

class LiveExtractorTest {
    private fun sports(vararg texts: String) = LiveExtractor.parseSamsungSports(
        "Premier League",
        LiveExtractor.addTexts(emptyList(), texts.toList(), keepRepeats = true),
        emptyList(),
    )

    @Test
    fun `a tied match keeps both scores`() {
        val match = sports("1", "63'", "1", "ARS", "Premier League", "CHE", "Saka 12'")!!
        assertEquals("1 - 1", match.critical)
        assertEquals("1", match.match.homeScore)
        assertEquals("1", match.match.awayScore)
        assertEquals("63'", match.match.status)
        assertEquals("ARS", match.match.home)
        assertEquals("CHE", match.match.away)
        assertEquals("", match.match.kickoff)
    }

    @Test
    fun `an even chance of winning keeps both sides`() {
        val match = sports("16:00", "ARS", "Premier League", "CHE", "Win Probability", "35%", "30%", "35%")!!
        assertEquals("ARS 35% · CHE 35%", match.match.summary)
        assertEquals("16:00", match.match.kickoff)
    }

    @Test
    fun `repeats count towards the limit of lines`() {
        fun read(keepRepeats: Boolean, texts: List<String>) =
            LiveExtractor.Inflated(keepRepeats).apply { texts.forEach(::add) }.texts
        assertEquals(List(12) { "1" }, read(true, List(40) { "1" }))
        // Elsewhere a repeat is dropped and takes no room from the texts after it.
        assertEquals(List(12) { "$it" }, read(false, List(40) { "${it / 3}" }))
    }

    @Test
    fun `other cards still say each thing once`() {
        val first = LiveExtractor.addTexts(emptyList(), listOf("On the way", "10 min", "On the way"), keepRepeats = false)
        assertEquals(listOf("On the way", "10 min"), first)
        assertEquals(listOf("On the way", "10 min", "Track"), LiveExtractor.addTexts(first, listOf("10 min", "Track"), keepRepeats = false))
    }
}
