// Samples memory and disk activity of one process every two seconds.
// Output, one line per sample:
//   <pressure level> <physical footprint> <bytes read from disk> <swap used>
//   <CPU time at background or maintenance QoS> <CPU time at any QoS>
// The last two let the panel detect an agent that macOS runs throttled.
// The pressure level is kern.memorystatus_vm_pressure_level: 1 normal,
// 2 warning, 4 critical. Exits when the process ends or stdout closes.
import Darwin

guard CommandLine.arguments.count == 2, let pid = Int32(CommandLine.arguments[1]), pid > 0 else { exit(64) }
setvbuf(stdout, nil, _IOLBF, 0)

func sysctlValue<T>(_ name: String, _ initial: T) -> T {
    var value = initial
    var size = MemoryLayout<T>.size
    let status = withUnsafeMutableBytes(of: &value) { sysctlbyname(name, $0.baseAddress, &size, nil, 0) }
    return status == 0 ? value : initial
}

let parent = getppid()
while getppid() == parent {
    var info = rusage_info_v4()
    let status = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) }
    }
    if status != 0 { exit(0) }
    let pressure: Int32 = sysctlValue("kern.memorystatus_vm_pressure_level", 0)
    let swap: xsw_usage = sysctlValue("vm.swapusage", xsw_usage())
    let throttled = info.ri_cpu_time_qos_background &+ info.ri_cpu_time_qos_maintenance
    let total = throttled &+ info.ri_cpu_time_qos_default &+ info.ri_cpu_time_qos_utility &+ info.ri_cpu_time_qos_legacy
        &+ info.ri_cpu_time_qos_user_initiated &+ info.ri_cpu_time_qos_user_interactive
    print(pressure, info.ri_phys_footprint, info.ri_diskio_bytesread, swap.xsu_used, throttled, total)
    if ferror(stdout) != 0 { exit(0) }
    sleep(2)
}
