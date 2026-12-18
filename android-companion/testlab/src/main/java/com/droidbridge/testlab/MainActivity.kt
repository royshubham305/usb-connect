package com.droidbridge.testlab

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ScrollView
import android.widget.TextView

class MainActivity : Activity() {

    private var logCounter = 0
    private lateinit var statusView: TextView
    private lateinit var listView: ListView
    private lateinit var detailView: TextView
    private lateinit var adapter: ArrayAdapter<String>
    private lateinit var relayView: TextView
    private lateinit var perfView: TextView
    private val handler = Handler(Looper.getMainLooper())
    private val periodicRefresh = object : Runnable {
        override fun run() {
            refresh()
            handler.postDelayed(this, 3000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 40, 40, 40)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        root.addView(TextView(this).apply {
            text = "DroidBridge Test Lab"
            textSize = 24f
        })
        root.addView(TextView(this).apply {
            text = if (TestLabDebug.available) {
                "Debug SDK is active in this build. Events stay inside this app."
            } else {
                "Release build. Debug SDK is not included."
            }
            textSize = 15f
            setPadding(0, 12, 0, 20)
        })

        val buttonColumn = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }
        val density = resources.displayMetrics.density
        root.addView(ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                (330 * density).toInt()
            )
            addView(buttonColumn)
        })

        buttonColumn.addView(Button(this).apply {
            text = "Generate log"
            setOnClickListener {
                logCounter++
                TestLabDebug.log(logCounter)
                refresh()
            }
        })
        buttonColumn.addView(Button(this).apply {
            text = "Trigger crash"
            setOnClickListener { triggerTestCrash() }
        })
        buttonColumn.addView(Button(this).apply {
            text = "Handled exception"
            setOnClickListener {
                try {
                    throw IllegalArgumentException("Handled test exception from Test Lab")
                } catch (error: IllegalArgumentException) {
                    TestLabDebug.capture(error)
                }
                refresh()
            }
        })
        buttonColumn.addView(Button(this).apply {
            text = "Refresh events"
            setOnClickListener { refresh() }
        })
        buttonColumn.addView(Button(this).apply {
            text = "Send now"
            setOnClickListener {
                TestLabDebug.sendNow()
                handler.postDelayed({ refresh() }, 800)
            }
        })

        buttonColumn.addView(Button(this).apply {
            text = "Allocate memory"
            setOnClickListener {
                perfView.text = TestLabDebug.allocateMemory()
                refresh()
            }
        })
        buttonColumn.addView(Button(this).apply {
            text = "Release memory"
            setOnClickListener {
                perfView.text = TestLabDebug.releaseMemory()
                refresh()
            }
        })
        buttonColumn.addView(Button(this).apply {
            text = "Burn CPU"
            setOnClickListener {
                perfView.text = TestLabDebug.burnCpu()
                refresh()
            }
        })
        buttonColumn.addView(Button(this).apply {
            text = "Freeze main thread"
            setOnClickListener { freezeMainThreadForTest() }
        })
        buttonColumn.addView(Button(this).apply {
            text = "Slow frames"
            setOnClickListener { startSlowFramesForTest() }
        })
        buttonColumn.addView(Button(this).apply {
            text = "Network success call"
            setOnClickListener {
                perfView.text = "Network success call running."
                TestLabDebug.networkSuccess { result ->
                    handler.post {
                        perfView.text = result
                        refresh()
                    }
                }
            }
        })
        buttonColumn.addView(Button(this).apply {
            text = "Network failure call"
            setOnClickListener {
                perfView.text = "Network failure call running."
                TestLabDebug.networkFailure { result ->
                    handler.post {
                        perfView.text = result
                        refresh()
                    }
                }
            }
        })
        buttonColumn.addView(Button(this).apply {
            text = "Open second screen"
            setOnClickListener {
                startActivity(Intent(this@MainActivity, SecondActivity::class.java))
            }
        })

        perfView = TextView(this).apply {
            text = "Performance test results show here."
            textSize = 14f
            setPadding(0, 16, 0, 0)
        }
        root.addView(perfView)

        relayView = TextView(this).apply {
            textSize = 14f
            setPadding(0, 20, 0, 0)
        }
        root.addView(relayView)

        statusView = TextView(this).apply {
            textSize = 14f
            setPadding(0, 20, 0, 12)
        }
        root.addView(statusView)

        adapter = ArrayAdapter(this, android.R.layout.simple_list_item_1, mutableListOf())
        listView = ListView(this).apply {
            adapter = this@MainActivity.adapter
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
            setOnItemClickListener { _, _, position, _ ->
                detailView.text = TestLabDebug.eventDetail(position)
            }
        }
        root.addView(listView)

        detailView = TextView(this).apply {
            text = "Tap an event to see details and stack trace."
            textSize = 13f
            setPadding(0, 16, 0, 0)
            setTextIsSelectable(true)
        }
        root.addView(ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
            addView(detailView)
        })

        setContentView(root)
        refresh()
    }

    override fun onResume() {
        super.onResume()
        if (::adapter.isInitialized) {
            refresh()
            handler.removeCallbacks(periodicRefresh)
            handler.postDelayed(periodicRefresh, 3000)
        }
    }

    override fun onPause() {
        handler.removeCallbacks(periodicRefresh)
        super.onPause()
    }

    private fun refresh() {
        val rows = TestLabDebug.eventRows()
        adapter.clear()
        adapter.addAll(rows)
        adapter.notifyDataSetChanged()
        statusView.text = "Stored events: " + rows.size +
            ". Dropped by store limit: " + TestLabDebug.droppedCount() + "."
        if (::relayView.isInitialized) {
            relayView.text = TestLabDebug.relayLine()
        }
    }

    private fun triggerTestCrash() {
        throw IllegalStateException("Test Lab crash on purpose")
    }

    /**
     * Blocks the main thread for about 3 seconds on purpose. The freeze
     * watchdog stack trace should name this function.
     */
    private fun freezeMainThreadForTest() {
        perfView.text = "Freezing the main thread for about 3 seconds."
        Thread.sleep(3000)
        perfView.text = "Main thread freeze finished. Look for a FREEZE event."
        refresh()
    }

    /** Heavy work on the main thread again and again, so frames go slow. */
    private fun startSlowFramesForTest() {
        perfView.text = "Doing heavy main thread work for slow frames."
        var roundsLeft = 50
        val step = object : Runnable {
            override fun run() {
                heavyWorkForSlowFrame()
                roundsLeft--
                if (roundsLeft > 0) {
                    handler.postDelayed(this, 16)
                } else {
                    perfView.text =
                        "Slow frames finished. Look for a FRAME summary event."
                    refresh()
                }
            }
        }
        handler.post(step)
    }

    private fun heavyWorkForSlowFrame() {
        val endAt = System.nanoTime() + 70_000_000L
        var value = 0.0
        while (System.nanoTime() < endAt) {
            value += Math.sqrt(value + 1.0)
        }
        if (value == -1.0) {
            // Never true. Keeps the loop result observable.
            perfView.text = "unreachable"
        }
    }
}
