package com.example.iresponderapp.supabase

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.RingtoneManager
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import com.example.iresponderapp.R
import com.example.iresponderapp.ResponderDetailActivity
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.postgrest.query.filter.FilterOperator
import io.github.jan.supabase.realtime.PostgresAction
import io.github.jan.supabase.realtime.RealtimeChannel
import io.github.jan.supabase.realtime.channel
import io.github.jan.supabase.realtime.postgresChangeFlow
import io.github.jan.supabase.realtime.realtime
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull

/**
 * Manages realtime notifications subscription via Supabase Realtime.
 * Notifies listeners when new notifications arrive.
 */
class NotificationsRealtimeManager(
    private val client: SupabaseClient,
    private val notificationsRepo: SupabaseNotificationsRepository
) {
    companion object {
        private const val TAG = "NotificationsRealtime"
        private const val CHANNEL_ID = "ireport_notifications"
        private const val CHANNEL_NAME = "iReport Notifications"
    }

    private var context: Context? = null

    fun setContext(ctx: Context) {
        context = ctx.applicationContext
    }

    /**
     * Listener interface for notification events
     */
    interface Listener {
        fun onNewNotification(notification: AppNotification)
        fun onUnreadCountChanged(count: Int)
    }

    private val listeners = mutableListOf<Listener>()
    private var subscriptionJob: Job? = null
    @Volatile private var activeChannel: RealtimeChannel? = null
    @Volatile private var isSubscribed = false
    @Volatile private var isStarting = false
    private val deliveredNotificationIds = LinkedHashSet<Long>()

    fun addListener(listener: Listener) {
        synchronized(listeners) {
            if (!listeners.contains(listener)) listeners.add(listener)
        }
    }

    fun removeListener(listener: Listener) {
        synchronized(listeners) {
            listeners.remove(listener)
        }
    }

    private fun snapshotListeners(): List<Listener> = synchronized(listeners) { listeners.toList() }

    /**
     * Start listening for realtime notifications.
     * Call this after user logs in.
     */
    fun start() {
        if (isSubscribed || isStarting || subscriptionJob?.isActive == true) {
            Log.d(TAG, "Already subscribed or starting realtime notifications")
            return
        }

        val userId = client.auth.currentUserOrNull()?.id
        if (userId == null) {
            Log.w(TAG, "Cannot start realtime: user not authenticated")
            return
        }

        isStarting = true
        subscriptionJob = CoroutineScope(Dispatchers.IO).launch {
            try {
                val channelName = "notifications_$userId"
                val channel = client.channel(channelName)
                activeChannel = channel

                // Subscribe to INSERT events on notifications table for this user
                channel.postgresChangeFlow<PostgresAction.Insert>(schema = "public") {
                    table = "notifications"
                    filter("recipient_id", FilterOperator.EQ, userId)
                }.onEach { change ->
                    Log.d(TAG, "Received realtime notification insert")
                    handleNewNotification(change)
                }.launchIn(this)

                channel.postgresChangeFlow<PostgresAction.Update>(schema = "public") {
                    table = "notifications"
                    filter("recipient_id", FilterOperator.EQ, userId)
                }.onEach { refreshUnreadCount() }.launchIn(this)

                // Subscribe to the channel
                channel.subscribe()
                isSubscribed = true
                Log.d(TAG, "Subscribed to realtime notifications for user: $userId")
            } catch (e: Exception) {
                isSubscribed = false
                Log.e(TAG, "Failed to subscribe to realtime: ${e.message}", e)
            } finally {
                isStarting = false
            }
        }
    }

    /**
     * Stop listening for realtime notifications.
     * Call this when user logs out.
     */
    fun stop() {
        val channelToRemove = activeChannel
        activeChannel = null
        subscriptionJob?.cancel()
        subscriptionJob = null
        isSubscribed = false
        isStarting = false
        synchronized(deliveredNotificationIds) {
            deliveredNotificationIds.clear()
        }
        if (channelToRemove != null) {
            CoroutineScope(Dispatchers.IO).launch {
                runCatching { channelToRemove.unsubscribe() }
                runCatching { client.realtime.removeChannel(channelToRemove) }
            }
        }
        Log.d(TAG, "Stopped realtime notifications subscription")
    }

    private suspend fun handleNewNotification(change: PostgresAction.Insert) {
        try {
            val record = change.record
            val notification = parseNotificationFromRecord(record)

            if (notification != null) {
                // Reconnects and an initial catch-up can deliver the same row
                // more than once. Only deduplicate when the DB id is positive.
                if (notification.id > 0L) {
                    synchronized(deliveredNotificationIds) {
                        if (!deliveredNotificationIds.add(notification.id)) return
                        while (deliveredNotificationIds.size > 200) {
                            deliveredNotificationIds.iterator().next().let(deliveredNotificationIds::remove)
                        }
                    }
                }
                val currentListeners = snapshotListeners()
                withContext(Dispatchers.Main) {
                    currentListeners.forEach { it.onNewNotification(notification) }
                }

                val count = notificationsRepo.getUnreadCount()
                val updatedListeners = snapshotListeners()
                withContext(Dispatchers.Main) {
                    updatedListeners.forEach { it.onUnreadCountChanged(count) }
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "Error handling notification: ${e.message}", e)
        }
    }

    private fun showSystemNotification(notification: AppNotification) {
        val ctx = context ?: return

        val intent = Intent(ctx, ResponderDetailActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
            notification.incidentId?.let { putExtra("INCIDENT_KEY", it) }
        }

        val pendingIntent = PendingIntent.getActivity(
            ctx,
            notification.id.toInt(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)

        val notificationBuilder = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notifications)
            .setContentTitle(notification.title)
            .setContentText(notification.body)
            .setAutoCancel(true)
            .setSound(soundUri)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(pendingIntent)
            .setStyle(NotificationCompat.BigTextStyle().bigText(notification.body))

        val notificationManager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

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

        notificationManager.notify(notification.id.toInt(), notificationBuilder.build())
    }

    private fun jsonString(value: Any?): String? = when (value) {
        null, JsonNull -> null
        is JsonPrimitive -> value.contentOrNull
        is JsonElement -> value.toString().trim('"').takeIf { it.isNotEmpty() && !it.equals("null", true) }
        else -> value.toString().takeIf { it.isNotEmpty() && !it.equals("null", true) }
    }

    private fun jsonLong(value: Any?): Long = when (value) {
        is JsonPrimitive -> value.longOrNull ?: value.contentOrNull?.toLongOrNull() ?: 0L
        is Number -> value.toLong()
        is String -> value.toLongOrNull() ?: 0L
        else -> 0L
    }

    private fun jsonBoolean(value: Any?): Boolean = when (value) {
        is JsonPrimitive -> value.booleanOrNull ?: value.contentOrNull?.equals("true", true) ?: false
        is Boolean -> value
        is String -> value.equals("true", true)
        else -> false
    }

    private fun parseNotificationFromRecord(record: Map<String, Any?>): AppNotification? {
        return try {
            AppNotification(
                id = jsonLong(record["id"]),
                recipientId = jsonString(record["recipient_id"]) ?: "",
                incidentId = jsonString(record["incident_id"]),
                title = jsonString(record["title"]) ?: "",
                body = jsonString(record["body"]) ?: "",
                isRead = jsonBoolean(record["is_read"]),
                createdAt = jsonString(record["created_at"]) ?: ""
            )
        } catch (e: Exception) {
            Log.e(TAG, "Failed to parse notification: ${e.message}", e)
            null
        }
    }

    /**
     * Manually refresh unread count and notify listeners.
     * Useful for initial load or after marking notifications as read.
     */
    fun refreshUnreadCount() {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val count = notificationsRepo.getUnreadCount()
                val currentListeners = snapshotListeners()
                withContext(Dispatchers.Main) {
                    currentListeners.forEach { it.onUnreadCountChanged(count) }
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to refresh unread count: ${e.message}", e)
            }
        }
    }
}
