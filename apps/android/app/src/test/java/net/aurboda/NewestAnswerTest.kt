package net.aurboda

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NewestAnswerTest {
    private val answers = NewestAnswer()

    @Test
    fun `answers in the order asked are all taken`() {
        val first = answers.ask()
        val second = answers.ask()
        assertTrue(answers.take(first))
        assertTrue(answers.take(second))
    }

    @Test
    fun `an answer that a later one overtook is not taken`() {
        val first = answers.ask()
        val second = answers.ask()
        assertTrue(answers.take(second))
        assertFalse(answers.take(first))
        assertTrue(answers.take(answers.ask()))
    }

    @Test
    fun `an earlier answer is taken when the later question got none`() {
        val first = answers.ask()
        answers.ask()
        assertTrue(answers.take(first))
    }
}
