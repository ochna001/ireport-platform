package com.example.iresponderapp.services

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.example.iresponderapp.IreportApp
import com.example.iresponderapp.R
import com.example.iresponderapp.ResponderDetailActivity
import com.google.android.gms.location.CurrentLocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.postgrest.postgrest
import java.util.UUID
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

class ArrivalEtaService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val client get() = (application as IreportApp).supabaseClient
    private var trip: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val incidentId = intent?.getStringExtra("INCIDENT_KEY")
        if (intent?.action == STOP) {
            if (incidentId == null || sharingIncidentId == incidentId) {
                trip?.cancel()
            }
            if (trip == null || trip?.isActive != true) {
                sharingIncidentId = null
                trip = null
                stopSelf(startId)
            }
            return START_NOT_STICKY
        }

        // Android O+ requires startForeground() for every startForegroundService() call before returning.
        startForeground(NOTIFICATION_ID, notification(incidentId ?: sharingIncidentId ?: ""))

        if (trip?.isActive == true) {
            return START_NOT_STICKY
        }

        val latitude = intent?.getDoubleExtra("LATITUDE", Double.NaN) ?: Double.NaN
        val longitude = intent?.getDoubleExtra("LONGITUDE", Double.NaN) ?: Double.NaN
        val officer = client.auth.currentUserOrNull()?.id
        if (incidentId == null || officer == null || !hasPreciseLocation() ||
            latitude !in -90.0..90.0 || longitude !in -180.0..180.0
        ) {
            sharingIncidentId = null
            trip = null
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf(startId)
            return START_NOT_STICKY
        }

        sharingIncidentId = incidentId
        val sessionId = UUID.randomUUID().toString()
        trip = scope.launch {
            try {
                var started = false
                var lastContact = SystemClock.elapsedRealtime()
                while (isActive && hasPreciseLocation() && client.auth.currentUserOrNull()?.id == officer) {
                    try {
                        if (!started) {
                            if (!publish(incidentId, sessionId, "start")) break
                            started = true
                        }
                        val position = getPosition()
                        val duration = position?.let {
                            withContext(Dispatchers.IO) {
                                try {
                                    DrivingRoute.estimateSeconds(it.latitude, it.longitude, latitude, longitude)
                                } catch (error: java.io.IOException) {
                                    Log.w(TAG, "Route temporarily unavailable")
                                    null
                                } catch (error: org.json.JSONException) {
                                    Log.w(TAG, "Route response was invalid")
                                    null
                                }
                            }
                        }?.takeIf { it in 0..86400 }
                        if (!publish(incidentId, sessionId, "update", duration)) break
                        lastContact = SystemClock.elapsedRealtime()
                    } catch (error: CancellationException) {
                        throw error
                    } catch (error: Exception) {
                        if (SystemClock.elapsedRealtime() - lastContact >= 120_000) break
                        Log.w(TAG, "ETA update unavailable; will retry")
                    }
                    delay(30_000)
                }
            } finally {
                withContext(NonCancellable) {
                    try {
                        if (client.auth.currentUserOrNull()?.id == officer) {
                            withTimeoutOrNull(5_000) { publish(incidentId, sessionId, "stop") }
                        }
                    } catch (_: Exception) {
                        // Viewers expire the last estimate even if the stop request cannot reach the server.
                    } finally {
                        sharingIncidentId = null
                        trip = null
                        stopForeground(STOP_FOREGROUND_REMOVE)
                        stopSelf()
                    }
                }
            }
        }
        return START_NOT_STICKY
    }

    private suspend fun publish(incidentId: String, sessionId: String, action: String, duration: Int? = null): Boolean =
        withTimeoutOrNull(10_000) {
            client.postgrest.rpc("publish_incident_arrival_eta", buildJsonObject {
                put("p_incident_id", incidentId)
                put("p_session_id", sessionId)
                put("p_action", action)
                if (duration != null) put("p_duration_seconds", duration)
            }).decodeAs<Boolean>()
        } ?: throw java.io.IOException("ETA request timed out")

    private fun hasPreciseLocation() =
        ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private suspend fun getPosition(): Location? = suspendCancellableCoroutine { continuation ->
        val cancellation = CancellationTokenSource()
        continuation.invokeOnCancellation { cancellation.cancel() }
        val request = CurrentLocationRequest.Builder()
            .setPriority(Priority.PRIORITY_HIGH_ACCURACY)
            .setMaxUpdateAgeMillis(5_000)
            .setDurationMillis(10_000)
            .build()
        LocationServices.getFusedLocationProviderClient(this).getCurrentLocation(request, cancellation.token)
            .addOnCompleteListener { result ->
                if (continuation.isActive) {
                    continuation.resume(if (result.isSuccessful) result.result?.takeIf { it.hasAccuracy() && it.accuracy <= 100 } else null)
                }
            }
    }

    private fun notification(incidentId: String): android.app.Notification {
        val manager = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "Responder arrival estimate", NotificationManager.IMPORTANCE_LOW))
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val open = Intent(this, ResponderDetailActivity::class.java).putExtra("INCIDENT_KEY", incidentId)
        val stop = Intent(this, ArrivalEtaService::class.java).setAction(STOP).putExtra("INCIDENT_KEY", incidentId)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notifications)
            .setContentTitle("Responder ETA sharing")
            .setContentText("Updating the arrival estimate for this incident.")
            .setContentIntent(PendingIntent.getActivity(this, 0, open, flags))
            .addAction(0, "Stop sharing", PendingIntent.getService(this, 0, stop, flags))
            .setOngoing(true)
            .build()
    }

    override fun onDestroy() {
        scope.cancel()
        trip = null
        sharingIncidentId = null
        super.onDestroy()
    }

    companion object {
        private const val TAG = "ArrivalEtaService"
        private const val CHANNEL = "response_arrival_eta"
        private const val NOTIFICATION_ID = 8011
        private const val STOP = "stop_arrival_eta"
        @Volatile private var sharingIncidentId: String? = null

        @JvmStatic
        fun start(context: Context, incidentId: String, latitude: Double, longitude: Double): Boolean {
            if (sharingIncidentId != null) return false
            sharingIncidentId = incidentId
            val intent = Intent(context, ArrivalEtaService::class.java).putExtra("INCIDENT_KEY", incidentId)
                .putExtra("LATITUDE", latitude).putExtra("LONGITUDE", longitude)
            try {
                ContextCompat.startForegroundService(context, intent)
                return true
            } catch (e: Exception) {
                sharingIncidentId = null
                Log.e(TAG, "Failed to start ETA service: ${e.message}", e)
                return false
            }
        }

        @JvmStatic
        fun stop(context: Context, incidentId: String) {
            if (sharingIncidentId == incidentId) {
                context.startService(Intent(context, ArrivalEtaService::class.java).setAction(STOP)
                    .putExtra("INCIDENT_KEY", incidentId))
            }
        }

        @JvmStatic
        fun stopAll(context: Context) {
            if (sharingIncidentId != null) {
                context.startService(Intent(context, ArrivalEtaService::class.java).setAction(STOP))
            }
        }

        @JvmStatic
        fun isSharing(incidentId: String?): Boolean = incidentId != null && sharingIncidentId == incidentId
    }
}
