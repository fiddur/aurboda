package net.aurboda.phonesensors

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.util.Log
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlin.math.max

private const val TAG = "PhoneSoundSampler"
private const val SAMPLE_RATE = 44100
private const val SETTLE_MS = 300
private const val MIN_BUFFER_BYTES = 8192

fun hasRecordAudioPermission(context: Context): Boolean =
  ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

@SuppressLint("MissingPermission")
suspend fun samplePhoneSoundLevel(
  context: Context,
  seconds: Int,
): Double? =
  withContext(Dispatchers.IO) {
    if (!hasRecordAudioPermission(context)) return@withContext null
    val minBuffer = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    if (minBuffer <= 0) return@withContext null
    val bufferSize = max(minBuffer, MIN_BUFFER_BYTES)
    val record =
      try {
        AudioRecord(
          MediaRecorder.AudioSource.VOICE_RECOGNITION,
          SAMPLE_RATE,
          AudioFormat.CHANNEL_IN_MONO,
          AudioFormat.ENCODING_PCM_16BIT,
          bufferSize,
        )
      } catch (e: Exception) {
        Log.w(TAG, "Could not open the microphone", e)
        return@withContext null
      }
    try {
      if (record.state != AudioRecord.STATE_INITIALIZED) return@withContext null
      record.startRecording()
      val skip = SAMPLE_RATE.toLong() * SETTLE_MS / 1000
      val wanted = SAMPLE_RATE.toLong() * seconds
      val buffer = ShortArray(bufferSize / 2)
      var seen = 0L
      var count = 0L
      var sumOfSquares = 0.0
      while (count < wanted) {
        ensureActive()
        val read = record.read(buffer, 0, buffer.size)
        if (read <= 0) break
        for (i in 0 until read) {
          if (seen++ < skip) continue
          if (count >= wanted) break
          val sample = buffer[i].toDouble()
          sumOfSquares += sample * sample
          count++
        }
      }
      soundLevelDb(sumOfSquares, count)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      Log.w(TAG, "Could not sample the sound level", e)
      null
    } finally {
      runCatching { record.stop() }
      record.release()
    }
  }
