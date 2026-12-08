Pod::Spec.new do |s|
  s.name = 'AIbertUsageWidgets'
  s.version = '0.1.0'
  s.summary = 'Hands the quota and daily usage snapshot to the iOS home-screen widgets and refreshes it in the background.'
  s.description = s.summary
  s.license = { :type => 'Apache-2.0' }
  s.author = 'AIbert'
  s.homepage = 'https://github.com/llcccww12/AIbert-V2'
  s.source = { git: s.homepage }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'WidgetKit', 'BackgroundTasks'
  s.source_files = '**/*.swift'
end
