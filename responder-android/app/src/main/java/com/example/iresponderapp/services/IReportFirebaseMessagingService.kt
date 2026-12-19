package com.example.iresponderapp.services

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.RingtoneManager
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.TaskStackBuilder
import com.example.iresponderapp.IreportApp
import com.example.iresponderapp.IncidentTeamChatActivity
import com.example.iresponderapp.R
import com.example.iresponderapp.ResponderDashboard
import com.example.iresponderapp.ResponderDetailActivity
import com.example.iresponderapp.util.PreferencesManager
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import io.github.jan.supabase.auth.auth
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Firebase Cloud Messaging service for handling push notifications
 * across foreground, background, and killed app states.
 */
class IReportFirebaseMessagingService : FirebaseMessagingService() {

    companion object {
        private const val TAG = "FCMService"
        private const val CHANNEL_ID = "ireport_notifications"
        private const val CHANNEL_NAME = "iReport Notifications"
    }

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        Log.d(TAG, "FCM token refreshed")

        val preferencesManager = PreferencesManager(applicationContext)

        if (!preferencesManager.isPushNotificationsEnabled()) {
            Log.d(TAG, "Push notifications disabled, not storing token")
            return
        }

        CoroutineScope(Dispatchers.IO).launch {
            try {
                val app = application as? IreportApp ?: return@launch
                runCatching { app.supabaseClient.auth.awaitInitialization() }
                val userId = app.authRepository.getCurrentUserId()
                if (userId != null) {
                    val deviceId = preferencesManager.getDeviceId()
                    app.pushTokenRepository.storePushToken(token, userId, deviceId)
                    preferencesManager.setLastPushToken(token)
                    Log.d(TAG, "FCM token stored in Supabase for device: $deviceId")
                } else {
                    Log.w(TAG, "User not logged in, token not stored")
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to store FCM token: ${e.message}", e)
            }
        }
    }

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        super.onMessageReceived(remoteMessage)
        Log.d(TAG, "Message received from: ${remoteMessage.from}")

        val title = remoteMessage.notification?.title ?: remoteMessage.data["title"] ?: "iReport"
        val body = remoteMessage.notification?.body ?: remoteMessage.data["body"] ?: ""
        if (remoteMessage.notification != null || remoteMessage.data.isNotEmpty()) {
            // onMessageReceived already executes on Firebase's background worker thread.
            // Await auth init synchronously (bounded) so Android does not kill the service before notify().
            runBlocking(Dispatchers.IO) {
                val app = application as? IreportApp ?: return@runBlocking
                withTimeoutOrNull(8000L) {
                    runCatching { app.supabaseClient.auth.awaitInitialization() }
                }
                showNotification(title, body, remoteMessage.data)
            }
        }
    }

    private fun showNotification(title: String, body: String, data: Map<String, String>) {
        val app = application as? IreportApp ?: return
        val currentUserId = app.authRepository.getCurrentUserId()
        if (currentUserId.isNullOrBlank() ||
            !PreferencesManager(applicationContext).isPushNotificationsEnabled()
        ) return

        // Guard shared devices: ignore push payloads addressed to a different account.
        val recipientId = data["recipient_id"]
        if (!recipientId.isNullOrBlank() && !recipientId.equals(currentUserId, ignoreCase = true)) {
            Log.d(TAG, "Ignoring push notification addressed to another account")
            return
        }

        val incidentId = data["incident_id"]
        val chatScope = data["chat_scope"]?.trim()?.lowercase().orEmpty()
        val dashboardIntent = Intent(this, ResponderDashboard::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }

        val pendingIntent = if (!incidentId.isNullOrBlank()) {
            val isTeamChat = chatScope == "team" ||
                title.equals("Team chat message", true) ||
                title.equals("Team chat", true)
            val isResidentChat = !isTeamChat && (
                chatScope == "resident" ||
                    title.equals("Resident message", true) ||
                    title.equals("Dispatcher message", true) ||
                    title.equals("Responder message", true)
                )
            val isChat = isTeamChat || isResidentChat
            val targetIntent = Intent(
                this,
                if (isChat) IncidentTeamChatActivity::class.java else ResponderDetailActivity::class.java
            ).apply {
                if (isResidentChat) putExtra("RESIDENT_CHAT", true)
                putExtra("INCIDENT_KEY", incidentId)
                data["notification_id"]?.let { putExtra("notification_id", it) }
            }
            TaskStackBuilder.create(this)
                .addNextIntent(dashboardIntent)
                .addNextIntent(targetIntent)
                .getPendingIntent(
                    notificationRequestCode(data, title, body),
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
        } else {
            data["notification_id"]?.let { dashboardIntent.putExtra("notification_id", it) }
            PendingIntent.getActivity(
                this,
                notificationRequestCode(data, title, body),
                dashboardIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        val defaultSoundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        val formattedTitle = com.example.iresponderapp.supabase.AdminDisplayNames.format(title)
        val formattedBody = com.example.iresponderapp.supabase.AdminDisplayNames.format(body)

        val notificationBuilder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notifications)
            .setContentTitle(formattedTitle)
            .setContentText(formattedBody)
            .setAutoCancel(true)
            .setSound(defaultSoundUri)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(pendingIntent)
            .setStyle(NotificationCompat.BigTextStyle().bigText(formattedBody))

        val notificationManager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Notifications for incident updates and assignments"
                enableVibration(true)
                enableLights(true)
            }
            notificationManager.createNotificationChannel(channel)
        }

        notificationManager.notify(notificationId(data, title, body), notificationBuilder.build())
    }

    private fun notificationId(data: Map<String, String>, title: String, body: String): Int {
        val stableId = data["notification_id"] ?: "${data["incident_id"] ?: ""}|$title|$body"
        return stableId.hashCode().takeIf { it != 0 } ?: 1
    }

    private fun notificationRequestCode(data: Map<String, String>, title: String, body: String): Int {
        return notificationId(data, title, body)
    }
}
