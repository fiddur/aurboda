package net.aurboda

/**
 * For a question asked again while an answer is awaited: an answer to an earlier asking that comes after the answer
 * to a later one is out of date. For one thread.
 */
internal class NewestAnswer {
    private var asked = 0
    private var taken = 0

    fun ask(): Int = ++asked

    /** Whether the answer to [ask] is still news. */
    fun take(ask: Int): Boolean {
        if (ask < taken) return false
        taken = ask
        return true
    }
}
