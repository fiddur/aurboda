package net.aurboda

import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

data class SeenRequest(
  val token: String,
  val body: String,
) {
  /** The numbers under [key] in the body, in their order. */
  fun numbers(key: String): List<Double> = Regex("\"$key\": *([0-9.]+)").findAll(body).map { it.groupValues[1].toDouble() }.toList()
}

/** Answers on this machine and keeps what it was asked, for a service that makes its own client. */
class LocalServer(
  private val status: () -> Int = { 200 },
) {
  private val socket = ServerSocket(0)
  val url = "http://127.0.0.1:${socket.localPort}"
  val seen = CopyOnWriteArrayList<SeenRequest>()

  init {
    thread(isDaemon = true) { while (true) answer() }
  }

  private fun answer() =
    socket.accept().use { client ->
      val input = client.getInputStream().bufferedReader()
      val headers = generateSequence { input.readLine() }.takeWhile { it.isNotEmpty() }.toList()

      fun header(name: String) = headers.first { it.startsWith("$name: ", ignoreCase = true) }.substringAfter(": ")
      val body = CharArray(header("Content-Length").toInt()) { input.read().toChar() }.concatToString()
      seen += SeenRequest(token = header("Authorization").removePrefix("Bearer "), body = body)
      client.getOutputStream().write("HTTP/1.1 ${status()} -\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}".toByteArray())
    }
}
