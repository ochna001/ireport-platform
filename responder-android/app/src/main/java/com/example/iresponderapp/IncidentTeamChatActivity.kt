package com.example.iresponderapp

import android.os.Bundle
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.content.res.ColorStateList
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.widget.*
import androidx.appcompat.app.AppCompatActivity
import com.google.android.material.button.MaterialButton
import com.example.iresponderapp.supabase.IncidentStatusMeta
import com.example.iresponderapp.supabase.ParticipatingStationAssignment
import com.example.iresponderapp.util.KeyboardInsets
import com.example.iresponderapp.util.ResponderUi
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.postgrest.from
import io.github.jan.supabase.postgrest.postgrest
import io.github.jan.supabase.postgrest.query.Columns
import kotlinx.coroutines.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerialName
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.UUID
import java.text.SimpleDateFormat
import java.util.Locale

@Serializable private data class TeamMessage(val id:String,val body:String,
 @SerialName("sender_name") val name:String?=null,@SerialName("sender_role") val role:String,
 @SerialName("station_name") val station:String?=null,@SerialName("was_lead") val lead:Boolean=false,
 @SerialName("created_at") val time:String,@SerialName("media_urls") val mediaUrls:List<String> = emptyList())

class IncidentTeamChatActivity:AppCompatActivity() {
 private val scope=MainScope()
 private var polling:Job?=null
 private lateinit var incident:String
 private var residentChat = false
 private lateinit var messages:LinearLayout
 private lateinit var status:TextView
 private lateinit var input:EditText
 private lateinit var send:MaterialButton
 private lateinit var scroll:ScrollView
 private var lastIds=""
 private var pendingId:String?=null
 private var pendingBody=""
 private var sendProblem:String?=null
 private var sending=false
 private var residentChatAccessConfirmed=false
 private var residentChatRestriction:String?=null
 private val client get()=(application as IreportApp).supabaseClient
 private val ink=Color.rgb(20,43,38)
 private val muted=Color.rgb(83,105,99)
 private val green=Color.rgb(20,105,83)
 private fun dp(value:Int)=(value*resources.displayMetrics.density).toInt()
 private fun panel(color:Int)=GradientDrawable().apply{setColor(color);cornerRadius=dp(14).toFloat()}
 private fun text(value:String,size:Float,color:Int=ink)=TextView(this).apply{this.text=value;textSize=size;setTextColor(color)}
 private fun button(label:String)=MaterialButton(this).apply{text=label;isAllCaps=false;cornerRadius=dp(12);minHeight=dp(48);textSize=15f}
 override fun onCreate(state:Bundle?) {
  super.onCreate(state)
  incident=intent.getStringExtra("INCIDENT_KEY")?:run{finish();return}
  residentChat=intent.getBooleanExtra("RESIDENT_CHAT",false)
  pendingId=state?.getString("pendingId");pendingBody=state?.getString("pendingBody")?:""
  val root=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;setPadding(dp(16),dp(8),dp(16),dp(8));setBackgroundColor(Color.rgb(246,249,248))}
  val header=LinearLayout(this).apply{orientation=LinearLayout.HORIZONTAL;gravity=Gravity.CENTER_VERTICAL}
  header.addView(button("‹ Back").apply{setTextColor(green);backgroundTintList=ColorStateList.valueOf(Color.TRANSPARENT);setPadding(dp(8),0,dp(12),0);minWidth=0;minimumWidth=0;setOnClickListener{finish()}},LinearLayout.LayoutParams(-2,-2))
  header.addView(text(if(residentChat) "Resident conversation" else "Team chat",21f).apply{setTypeface(null,Typeface.BOLD)},LinearLayout.LayoutParams(0,-2,1f))
  if(!residentChat) header.addView(text("Staff only",12f).apply{ResponderUi.badge(this,"Staff only",green,Color.rgb(220,242,234))})
  root.addView(header)
  root.addView(text(if(residentChat) "Resident, dispatch and assigned responders" else "Your team, dispatch and assigned backup teams",13f,muted).apply{setPadding(0,dp(4),0,dp(8))})
  status=text("Loading messages…",12f,muted).apply{setPadding(0,dp(4),0,dp(8));accessibilityLiveRegion=android.view.View.ACCESSIBILITY_LIVE_REGION_POLITE};root.addView(status)
  messages=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;setPadding(0,dp(4),0,dp(8))}
  scroll=ScrollView(this).apply{addView(messages);isFillViewport=true};root.addView(scroll,LinearLayout.LayoutParams(-1,0,1f))
  val composer=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;background=panel(Color.WHITE);setPadding(dp(12),dp(8),dp(12),dp(8))}
  composer.addView(text(if(residentChat) "Message this conversation" else "Message team",13f,muted))
  input=EditText(this).apply{setTextColor(ink);setHintTextColor(muted);hint="Type a message…";textSize=16f;minHeight=dp(48);maxLines=3;inputType=android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE or android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES;filters=arrayOf(android.text.InputFilter.LengthFilter(2000));setText(state?.getString("draft")?:"")};composer.addView(input)
  send=button("Send").apply{backgroundTintList=ColorStateList.valueOf(green);setTextColor(Color.WHITE);setOnClickListener{sendMessage()}};composer.addView(send,LinearLayout.LayoutParams(-1,-2))
  root.addView(composer)
  scroll.addOnLayoutChangeListener{_,_,top,_,bottom,_,oldTop,_,oldBottom->
   val oldHeight=oldBottom-oldTop
   if(oldHeight>bottom-top && scroll.scrollY+oldHeight>=messages.height-dp(80)) scroll.post{scroll.fullScroll(ScrollView.FOCUS_DOWN)}
  }
  input.addTextChangedListener(object:TextWatcher{override fun beforeTextChanged(s:CharSequence?,start:Int,count:Int,after:Int){};override fun onTextChanged(s:CharSequence?,start:Int,before:Int,count:Int){updateSendButton()};override fun afterTextChanged(s:Editable?){} })
  updateComposerAccess()
  setContentView(root);KeyboardInsets.install(this,root)
 }
 override fun onResume(){
  super.onResume()
  polling=scope.launch {
   val notificationId=intent.getStringExtra("notification_id")?.toLongOrNull()
   if(notificationId!=null){
    val app=application as IreportApp
    try {
     app.notificationsRepository.markAsRead(notificationId)
     intent.removeExtra("notification_id")
     app.notificationsRealtimeManager.refreshUnreadCount()
    }catch(e:CancellationException){throw e}catch(_:Exception){}
   }
   while(isActive){if(!sending) refresh();delay(5000)}
  }
 }
 override fun onPause(){polling?.cancel();super.onPause()}
 override fun onDestroy(){scope.cancel();super.onDestroy()}
 override fun onSaveInstanceState(out:Bundle){out.putString("draft",input.text.toString());out.putString("pendingId",pendingId);out.putString("pendingBody",pendingBody);super.onSaveInstanceState(out)}
 private fun displayTime(value:String):String {
  val normalized=value.replace(Regex("(\\.\\d{3})\\d+"),"$1")
  for(pattern in listOf("yyyy-MM-dd'T'HH:mm:ss.SSSXXX","yyyy-MM-dd'T'HH:mm:ssXXX")){
   try{return SimpleDateFormat("MMM d · h:mm a",Locale.getDefault()).format(SimpleDateFormat(pattern,Locale.US).parse(normalized)!!)}catch(_:Exception){}
  }
  return value.replace('T',' ').take(16)
 }
 private fun showMessage(m:TeamMessage){
  val card=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;background=panel(Color.WHITE);setPadding(dp(12),dp(10),dp(12),dp(10))}
  val sender = m.name ?: when(m.role) {
   "resident" -> "Resident"
   "dispatcher" -> "Dispatch team"
   "responder" -> "Field responder"
   "agent_k" -> "Agent K"
   else -> "Participant"
  }
  card.addView(text(sender,14f).apply{setTypeface(null,Typeface.BOLD)})
  val meta=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL}
  if(m.lead)meta.addView(text("Team lead",12f).apply{ResponderUi.badge(this,"Team lead",Color.rgb(29,78,216),Color.rgb(219,234,254))},LinearLayout.LayoutParams(-2,-2).apply{topMargin=dp(4)})
  if(!residentChat) { meta.addView(text("${m.station?:"Admin"} · ${m.role}",12f,muted));card.addView(meta) }
  card.addView(text(m.body,16f).apply{setPadding(0,dp(8),0,dp(6));setTextIsSelectable(true)})
  m.mediaUrls.filter { it.startsWith("https://") }.forEachIndexed { index, url ->
   card.addView(button("Open attachment ${index + 1}").apply {
    setOnClickListener {
     try {
      startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url)))
     } catch (_: android.content.ActivityNotFoundException) {
      Toast.makeText(this@IncidentTeamChatActivity, "No app can open this attachment.", Toast.LENGTH_SHORT).show()
     }
    }
   })
  }
  card.addView(text(displayTime(m.time),12f,muted))
  messages.addView(card,LinearLayout.LayoutParams(-1,-2).apply{bottomMargin=dp(10)})
 }
 private suspend fun refresh(){
  try {
   val rows=withContext(Dispatchers.IO){client.postgrest.rpc(if(residentChat) "get_incident_messages" else "get_incident_team_messages",buildJsonObject{put("p_incident_id",incident)}).decodeList<TeamMessage>()}
   if(residentChat){
    residentChatAccessConfirmed=true
    residentChatRestriction=null
    updateComposerAccess()
   }
   val ids=rows.joinToString{it.id}
   if(ids!=lastIds){val atBottom=scroll.scrollY+scroll.height>=messages.height-dp(80);messages.removeAllViews();rows.forEach{showMessage(it)};lastIds=ids;if(atBottom)scroll.post{scroll.fullScroll(ScrollView.FOCUS_DOWN)}}
   status.text=sendProblem?:if(rows.isEmpty()) "No messages yet." else "Messages update automatically"
  }catch(e:CancellationException){throw e}catch(e:Exception){
   if (!handleResidentChatDenial(e)) {
    status.text=residentChatRestriction ?: sendProblem ?: "Chat could not refresh. Check your connection or assignment."
   }
  }
 }

 private suspend fun handleResidentChatDenial(error: Exception): Boolean {
  if (!residentChat) return false
  val detail = error.message.orEmpty()
  val closed = detail.contains("this conversation is closed", ignoreCase = true)
  if (!closed && !detail.contains("conversation is not available to this account", ignoreCase = true)) return false

  residentChatAccessConfirmed = false
  sendProblem = null
  updateComposerAccess()
  residentChatRestriction = if (closed) "This conversation is closed." else describeResidentChatRestriction()
  status.text = residentChatRestriction
  return true
 }

 private suspend fun describeResidentChatRestriction(): String = withContext(Dispatchers.IO) {
  val fallback = "This conversation is no longer available to your assignment. Contact dispatch if you need to follow up."
  try {
   val caseStatus = client.from("incidents").select(columns = Columns.list("status")) {
    filter { eq("id", incident) }
   }.decodeList<IncidentStatusMeta>().firstOrNull()?.status
   if (caseStatus in setOf("closed", "rejected", "cancelled")) return@withContext "This conversation is closed."

   val userId = client.auth.currentUserOrNull()?.id ?: return@withContext fallback
   val assignments = client.from("incident_station_assignments").select(
    columns = Columns.list("id", "incident_id", "station_id", "agency_id", "role", "status", "completed_officer_ids"),
   ) {
    filter {
     eq("incident_id", incident)
     contains("assigned_officer_ids", listOf(userId))
    }
   }.decodeList<ParticipatingStationAssignment>()
   if (assignments.any { it.status == "completed" || userId in it.completedOfficerIds }) {
    "Your assignment is complete. Dispatch is handling this conversation."
   } else fallback
  } catch (error: CancellationException) {
   throw error
  } catch (_: Exception) {
   fallback
  }
 }

 private fun updateComposerAccess() {
  input.isEnabled = !sending && (!residentChat || residentChatAccessConfirmed)
  updateSendButton()
 }

 private fun updateSendButton() {
  send.isEnabled = !sending && (!residentChat || residentChatAccessConfirmed) && input.text.isNotBlank()
  send.alpha = if (send.isEnabled) 1f else .45f
 }
 private fun sendMessage(){
  val body=input.text.toString().trim();if(body.isEmpty()||sending||(residentChat&&!residentChatAccessConfirmed))return
  if(pendingBody!=body||pendingId==null){pendingBody=body;pendingId=UUID.randomUUID().toString()}
  val key=pendingId!!;sending=true;sendProblem=null;send.isEnabled=false;send.alpha=.6f;send.text="Sending…";input.isEnabled=false
  scope.launch {
   try{withContext(Dispatchers.IO){client.postgrest.rpc(if(residentChat) "send_incident_message" else "send_incident_team_message",buildJsonObject{put("p_incident_id",incident);put("p_client_message_id",key);put("p_body",body)})};input.setText("");pendingId=null;refresh()}
   catch(e:CancellationException){throw e}catch(e:Exception){
    if (!handleResidentChatDenial(e)) {
     sendProblem=when{e.message?.contains("read only",true)==true->"This chat is now read only. Your message has been kept.";e.message?.contains("not assigned",true)==true->"Your assignment changed. Your message has been kept.";else->"Message not confirmed. Your text is kept—tap Send to retry."}
     status.text=sendProblem
    }
   }
   finally{sending=false;send.text="Send";updateComposerAccess()}
  }
 }
}
